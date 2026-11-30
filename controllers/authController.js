const bcrypt = require("bcrypt");
const crypto = require("crypto");
const User = require("../models/User");
const generateOtp = require("../utils/generateOtp");
const cleanUser = require("../utils/cleanUser");
const generateToken = require("../utils/generateToken");
const { getGlobalSettings } = require("../utils/globalSettings");
const { validatePassword } = require("../utils/passwordPolicy");
const { assertRealEmail } = require("../utils/emailCheck");
const { COOKIE_NAME, isTrustedDevice, registerTrustedDevice } = require("../utils/trsutedDevice");

const {
    sendOtpEmail, sendPasswordResetEmail
} = require("../services/emailService");

// One rule for every emailed code (sign-up, sign-in, password reset): each wrong code counts, and at the
// Settings limit (Security: max login attempts) the code is cancelled and the account locks for the
// lockout time. While locked, no new code is sent, so logging in again or "Resend" can't skip the lock.
const isLocked = (lockedUntil) => Boolean(lockedUntil && lockedUntil > new Date());

function lockedError(lockedUntil) {
    const minutes = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 60000));
    const error = new Error(`Too many wrong codes. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`);
    error.statusCode = 429;
    return error;
}

function triesLeftText(triesLeft) {
    return `${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left.`;
}

exports.emailSignup = async (req, res) => {
    const username = String(req.body.username || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const confirmPassword = String(req.body.confirmPassword || "");

    if (!username) {
        const error = new Error("Username is required.");
        error.statusCode = 400;
        throw error;
    }

    if (!email) {
        const error = new Error("Email is required.");
        error.statusCode = 400;
        throw error;
    }

    // Format, provider typos ("mgail.cmo") and a domain that can actually receive the code
    await assertRealEmail(email);

    if (!password) {
        const error = new Error("Password is required.");
        error.statusCode = 400;
        throw error;
    }

    if (!confirmPassword) {
        const error = new Error("Passwords confirm your password");
        error.statusCode = 400;
        throw error;
    }

    if (password !== confirmPassword) {
        const error = new Error("Passwords do not match.");
        error.statusCode = 400;
        throw error;
    }

    await validatePassword(password);

    const existingUser = await User.findOne({
        email
    }).select(
        "+password +emailOtp +emailOtpExpires +emailOtpAttempts +emailOtpLockedUntil"
    );

    if (existingUser && !existingUser.verified && isLocked(existingUser.emailOtpLockedUntil)) {
        throw lockedError(existingUser.emailOtpLockedUntil);
    }

    if (existingUser?.verified) {
        const error = new Error("Email is already registered. Please login instead.");
        error.statusCode = 409;
        throw error;
    }

    if (existingUser && existingUser.provider === "google") {
        const error = new Error("This email is already registered with Google Sign-In.");
        error.statusCode = 409;
        throw error;
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const otp = generateOtp();

    let user;

    if (existingUser && !existingUser.verified) {
        existingUser.username = username;
        existingUser.email = email;
        existingUser.password = hashedPassword;
        existingUser.provider = "local";
        existingUser.role = "adopter";
        existingUser.status = "active";

        existingUser.verified = false;
        existingUser.emailOtp = otp;
        existingUser.emailOtpExpires = new Date(Date.now() + 10 * 60 * 1000);

        existingUser.emailOtpAttempts = 0;
        user = await existingUser.save();
    } else {
        user = await User.create({
            username,
            name: username,
            email,
            password: hashedPassword,
            provider: "local",
            role: "adopter",
            status: "active",
            verified: false,
            emailOtp: otp,
            emailOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
            emailOtpAttempts: 0,
        });
    }

    await sendOtpEmail(email, otp);

    return res.status(201).json({
        success: true,
        message: "Signup successful. Please check your email for the OTP Code.",
        email,
        user: cleanUser(user),
    });
};

exports.verifyOtp = async (req, res) => {
    const email = String(req.body.email || "").trim().toLowerCase();
    const otp = String(req.body.otp || "").trim();

    if (!email) {
        const error = new Error("Email is required.");
        error.statusCode = 400;
        throw error;
    }

    if (!otp) {
        const error = new Error("OTP is required.");
        error.statusCode = 400;
        throw error;
    }

    const user = await User.findOne({
        email,
    }).select(
        "+password +emailOtp +emailOtpExpires +emailOtpAttempts +emailOtpLockedUntil"
    );

    if (!user) {
        const error = new Error("User not found.");
        error.statusCode = 404;
        throw error;
    }

    if (!user.verified && isLocked(user.emailOtpLockedUntil)) {
        throw lockedError(user.emailOtpLockedUntil);
    }

    if (user.verified) {
        return res.json({
            success: true,
            message: "Account is already verified.",
            user: cleanUser(user),
        });
    }

    if (!user.emailOtp || !user.emailOtpExpires) {
        const error = new Error("No OTP Found. Please request a new code.");
        error.statusCode = 400;
        throw error;
    }

    if (user.emailOtpExpires < new Date()) {
        const error = new Error("OTP Expired. Please request a new code.");
        error.statusCode = 400;
        throw error;
    }

    const settings = await getGlobalSettings();
    const { maxLoginAttempts, lockoutMinutes } = settings.security;

    if (user.emailOtp !== otp) {
        user.emailOtpAttempts = (user.emailOtpAttempts || 0) + 1;

        if (user.emailOtpAttempts >= maxLoginAttempts) {
            user.emailOtp = "";
            user.emailOtpExpires = null;
            user.emailOtpLockedUntil = new Date(Date.now() + lockoutMinutes * 60 * 1000);
            await user.save();
            throw lockedError(user.emailOtpLockedUntil);
        }

        await user.save();
        const error = new Error(`Invalid OTP. ${triesLeftText(maxLoginAttempts - user.emailOtpAttempts)}`);
        error.statusCode = 400;
        throw error;
    }

    user.verified = true;
    user.emailOtp = "";
    user.emailOtpExpires = null;
    user.emailOtpAttempts = 0;
    user.emailOtpLockedUntil = null;
    await user.save();

    const token = generateToken(
        user,
        settings.security.sessionTimeoutMinutes
    );

    return res.json({
        success: true,
        message: "Email verified successfully.",
        token,
        user: cleanUser(user),
    });
};

exports.resendOtp = async (req, res) => {
    const email = String(req.body.email || "").trim().toLowerCase();

    if (!email) {
        const error = new Error("Email is required.");
        error.statusCode = 400;
        throw error;
    }

    const user = await User.findOne({
        email,
    }).select(
        "+emailOtp +emailOtpExpires +emailOtpAttempts +emailOtpLockedUntil"
    );

    if (!user) {
        const error = new Error("User not found.");
        error.statusCode = 404;
        throw error;
    }

    if (user.verified) {
        const error = new Error("Account is already verified.");
        error.statusCode = 400;
        throw error;
    }

    if (isLocked(user.emailOtpLockedUntil)) throw lockedError(user.emailOtpLockedUntil);

    const otp = generateOtp();
    user.emailOtp = otp;
    user.emailOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
    user.emailOtpAttempts = 0;
    await user.save();
    await sendOtpEmail(email, otp);

    return res.status(200).json({
        success: true,
        message: "New OTP send to your email.",
    });
};


exports.emailLogin = async (req, res) => {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    const settings = await getGlobalSettings();
    const { maxLoginAttempts, lockoutMinutes } = settings.security;

    const user = await User.findOne({ email }).select(
        "+password " +
        "+loginOtp " +
        "+loginOtpExpires " +
        "+loginOtpAttempts " +
        "+loginOtpLockedUntil " +
        "+passwordLoginAttempts " +
        "+passwordLoginLockedUntil"
    );

    if (!user) {
        const error = new Error("Invalid email or password.");
        error.statusCode = 401;
        throw error;
    }

    if (user.provider === "google" && !user.password) {
        const error = new Error("This account uses Google Sign-In.");
        error.statusCode = 400;
        throw error;
    }

    if (
        user.passwordLoginLockedUntil &&
        user.passwordLoginLockedUntil > new Date()
    ) {
        const error = new Error(
            "Too many failed login attempts. Please try again later."
        );
        error.statusCode = 429;
        throw error;
    }

    if (
        user.passwordLoginLockedUntil &&
        user.passwordLoginLockedUntil <= new Date()
    ) {
        user.passwordLoginLockedUntil = null;
        user.passwordLoginAttempts = 0;
    }

    const passwordMatches = await bcrypt.compare(
        password,
        user.password || ""
    );

    if (!passwordMatches) {
        user.passwordLoginAttempts =
            (user.passwordLoginAttempts || 0) + 1;

        if (user.passwordLoginAttempts >= maxLoginAttempts) {
            user.passwordLoginLockedUntil = new Date(
                Date.now() + lockoutMinutes * 60 * 1000
            );
        }

        await user.save();

        const error = new Error(
            user.passwordLoginLockedUntil
                ? "Too many failed login attempts. Your account is temporarily locked."
                : "Invalid email or password."
        );

        error.statusCode = user.passwordLoginLockedUntil ? 429 : 401;
        throw error;
    }

    if (!user.verified) {
        const error = new Error(
            "Please verify your email OTP before logging in."
        );
        error.statusCode = 403;
        error.needsVerification = true;
        error.email = user.email;
        throw error;
    }

    if (user.status === "disabled") {
        const error = new Error("This account has been deactivated. Contact the shelter staff if you think this is a mistake.");
        error.statusCode = 403;
        throw error;
    }

    user.passwordLoginAttempts = 0;
    user.passwordLoginLockedUntil = null;

    // Locked after too many wrong codes: logging in again must not hand out a fresh code
    if (isLocked(user.loginOtpLockedUntil)) {
        await user.save();
        throw lockedError(user.loginOtpLockedUntil);
    }

    const loginOtp = generateOtp();

    user.loginOtp = loginOtp;
    user.loginOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
    user.loginOtpAttempts = 0;
    user.loginOtpLockedUntil = null;

    const trustedToken = req.cookies?.[COOKIE_NAME];

    const trusted = await isTrustedDevice(user, trustedToken);

    if (trusted) {
        await user.save();

        const token = generateToken(
            user,
            settings.security.sessionTimeoutMinutes
        );

        return res.status(200).json({
            success: true,
            message: "Login successful.",
            requiresOtp: false,
            trustedDevice: true,
            token,
            user: cleanUser(user),
        });
    }

    await user.save();
    await sendOtpEmail(user.email, loginOtp);

    return res.status(200).json({
        success: true,
        message: "Login successful.",
        requiresOtp: true,
        user: cleanUser(user),
    });
};



exports.verifyLoginOtp = async (req, res) => {
    const email = String(req.body.email || "").trim().toLowerCase();
    const otp = String(req.body.otp || "").trim();

    if (!email || !otp) {
        const error = new Error("Email and OTP are required.");
        error.statusCode = 400;
        throw error;
    }

    const settings = await getGlobalSettings();
    const { maxLoginAttempts, lockoutMinutes, sessionTimeoutMinutes } =
        settings.security;

    const user = await User.findOne({ email }).select(
        "+loginOtp " +
        "+loginOtpExpires " +
        "+loginOtpAttempts " +
        "+loginOtpLockedUntil"
    );

    if (!user) {
        const error = new Error("Invalid OTP.");
        error.statusCode = 401;
        throw error;
    }

    if (isLocked(user.loginOtpLockedUntil)) throw lockedError(user.loginOtpLockedUntil);

    if (
        user.loginOtpLockedUntil &&
        user.loginOtpLockedUntil <= new Date()
    ) {
        user.loginOtpLockedUntil = null;
        user.loginOtpAttempts = 0;
    }

    if (!user.loginOtp || !user.loginOtpExpires) {
        const error = new Error(
            "No active login OTP found. Please log in again."
        );
        error.statusCode = 400;
        throw error;
    }

    if (user.loginOtpExpires < new Date()) {
        user.loginOtp = "";
        user.loginOtpExpires = null;
        user.loginOtpAttempts = 0;
        user.loginOtpLockedUntil = null;

        await user.save();

        const error = new Error(
            "Login OTP has expired. Please log in again."
        );
        error.statusCode = 400;
        throw error;
    }

    if (user.loginOtp !== otp) {
        user.loginOtpAttempts = (user.loginOtpAttempts || 0) + 1;

        if (user.loginOtpAttempts >= maxLoginAttempts) {
            user.loginOtp = "";
            user.loginOtpExpires = null;
            user.loginOtpLockedUntil = new Date(
                Date.now() + lockoutMinutes * 60 * 1000
            );

            await user.save();
            throw lockedError(user.loginOtpLockedUntil);
        }

        await user.save();

        const remainingAttempts =
            maxLoginAttempts - user.loginOtpAttempts;

        const error = new Error(`Invalid OTP. ${triesLeftText(remainingAttempts)}`);
        error.statusCode = 401;
        throw error;
    }

    user.loginOtp = "";
    user.loginOtpExpires = null;
    user.loginOtpAttempts = 0;
    user.loginOtpLockedUntil = null;

    await user.save();

    await registerTrustedDevice(user, req, res);

    const token = generateToken(
        user,
        sessionTimeoutMinutes
    );

    return res.status(200).json({
        success: true,
        message: "Login successful.",
        trustedDevice: true,
        token,
        user: cleanUser(user),
    });
};

exports.forgotPassword = async (req, res) => {
    const email = String(
        req.body.email || ""
    ).trim().toLowerCase();

    if (!email) {
        const e = new Error("Email is required.");
        e.statusCode = 400;
        throw e;
    }

    const user = await User.findOne({ email }).select(
        "+passwordResetToken +passwordResetExpires +passwordResetLockedUntil"
    );

    if (user && isLocked(user.passwordResetLockedUntil)) throw lockedError(user.passwordResetLockedUntil);

    if (!user) {
        return res.status(200).json({
            success: true,
            message:
                "If an account is associated with this email, password reset instructions have been sent.",
        });
    }

    if (user.provider === "google" && !user.password) {
        return res.status(200).json({
            success: true,
            message:
                "If an account is associated with this email, password reset instructions have been sent.",
        });
    }

    // Generate a 6-digit password reset OTP
    const resetOtp = String(
        Math.floor(
            100000 + Math.random() * 900000
        )
    );

    user.passwordResetToken = resetOtp;

    user.passwordResetExpires = new Date(
        Date.now() + 15 * 60 * 1000
    );
    user.passwordResetAttempts = 0;

    await user.save();

    await sendPasswordResetEmail(
        user.email,
        resetOtp
    );

    return res.status(200).json({
        success: true,
        message:
            "If an account is associated with this email, password reset instructions have been sent.",
    });
};

exports.resetPassword = async (req, res) => {
    const otp = String(
        req.body.otp || ""
    ).trim();

    const password = String(
        req.body.password || ""
    );

    const confirmPassword = String(
        req.body.confirmPassword || ""
    );

    if (!otp) {
        const e = new Error(
            "Password reset OTP is required."
        );
        e.statusCode = 400;
        throw e;
    }

    if (!password) {
        const e = new Error(
            "Password is required."
        );
        e.statusCode = 400;
        throw e;
    }

    if (!confirmPassword) {
        const e = new Error(
            "Please confirm your password."
        );
        e.statusCode = 400;
        throw e;
    }

    if (password !== confirmPassword) {
        const e = new Error(
            "Passwords do not match."
        );
        e.statusCode = 400;
        throw e;
    }

    await validatePassword(password);

    // The code is checked against this email's account only, and wrong codes count toward the lock
    const email = String(req.body.email || "").trim().toLowerCase();
    if (!email) {
        const e = new Error("Email is required.");
        e.statusCode = 400;
        throw e;
    }

    const user = await User.findOne({ email }).select(
        "+password " +
        "+passwordResetToken " +
        "+passwordResetExpires " +
        "+passwordResetAttempts " +
        "+passwordResetLockedUntil"
    );

    if (user && isLocked(user.passwordResetLockedUntil)) throw lockedError(user.passwordResetLockedUntil);

    const hasLiveCode = Boolean(user?.passwordResetToken && user.passwordResetExpires > new Date());
    if (!hasLiveCode) {
        const e = new Error("Invalid or expired password reset OTP.");
        e.statusCode = 400;
        throw e;
    }

    if (user.passwordResetToken !== otp) {
        const { maxLoginAttempts, lockoutMinutes } = (await getGlobalSettings()).security;
        user.passwordResetAttempts = (user.passwordResetAttempts || 0) + 1;

        if (user.passwordResetAttempts >= maxLoginAttempts) {
            user.passwordResetToken = "";
            user.passwordResetExpires = null;
            user.passwordResetLockedUntil = new Date(Date.now() + lockoutMinutes * 60 * 1000);
            await user.save();
            throw lockedError(user.passwordResetLockedUntil);
        }

        await user.save();
        const e = new Error(`Invalid or expired password reset OTP. ${triesLeftText(maxLoginAttempts - user.passwordResetAttempts)}`);
        e.statusCode = 400;
        throw e;
    }

    user.password = await bcrypt.hash(
        password,
        10
    );

    user.provider = "local";
    user.verified = true;

    user.passwordResetToken = "";
    user.passwordResetExpires = null;
    user.passwordResetAttempts = 0;
    user.passwordResetLockedUntil = null;

    user.loginOtp = "";
    user.loginOtpExpires = null;
    user.loginOtpAttempts = 0;
    user.loginOtpLockedUntil = null;

    await user.save();

    return res.status(200).json({
        success: true,
        message:
            "Password reset successfully. You can now login.",
    });
};

exports.googleSignup = async (req, res) => {
    const firebaseUser = req.firebaseUser;

    if (!firebaseUser) {
        const error = new Error("Firebase authentication information is missing");
        error.statusCode = 401;
        throw error;
    }

    const firebaseUid = firebaseUser.uid;
    const email = String(firebaseUser.email || "").trim().toLowerCase();
    const name = String(firebaseUser.name || "").trim();
    const profileImage = String(firebaseUser.picture || "").trim();

    if (!firebaseUid || !email) {
        const error = new Error("Required Google account information is missing.");
        error.statusCode = 400;
        throw error;
    }

    const existingUser = await User.findOne({
        $or: [
            { firebaseUid },
            { email },
        ],
    });

    if (existingUser) {
        const error = new Error("Account already registered. Please log in.");
        error.statusCode = 409;
        throw error;
    }

    const user = await User.create({
        firebaseUid,
        email,
        name,
        profileImage,
        provider: "google",
        role: "adopter",
        status: "active",
    });

    const settings = await getGlobalSettings();

    const token = generateToken(
        user,
        settings.security.sessionTimeoutMinutes
    );

    return res.status(200).json({
        success: true,
        message: "Signup successful",
        token,
        user: cleanUser(user),
    });
};

exports.googleLogin = async (req, res) => {
    const firebaseUser = req.firebaseUser;

    if (!firebaseUser) {
        const error = new Error("Firebase authentication information is missing");
        error.statusCode = 401;
        throw error;
    }

    const firebaseUid = firebaseUser.uid;
    const email = String(firebaseUser.email || "").trim().toLowerCase();

    if (!firebaseUid || !email) {
        const error = new Error("Required Google account information is missing.");
        error.statusCode = 400;
        throw error;
    }

    const user = await User.findOne({
        $or: [
            { firebaseUid },
            { email },
        ],
    }).select("+loginOtpLockedUntil");

    if (!user) {
        const error = new Error("You don't have an account with RescueBase. Please sign up first.");
        error.statusCode = 404;
        throw error;
    }

    if (user.status == "disabled") {
        const error = new Error("This account has been deactivated. Contact the shelter staff if you think this is a mistake.");
        error.statusCode = 403;
        throw error;
    }

    const trustedToken = req.cookies?.[COOKIE_NAME];

    const trusted = await isTrustedDevice(user, trustedToken);

    if (trusted) {
        const settings = await getGlobalSettings();

        const token = generateToken(
            user,
            settings.security.sessionTimeoutMinutes
        );

        return res.status(200).json({
            success: true,
            message: "Login successful.",
            requiresOtp: false,
            trustedDevice: true,
            token,
            user: cleanUser(user),
        });
    }

    if (isLocked(user.loginOtpLockedUntil)) throw lockedError(user.loginOtpLockedUntil);

    const loginOtp = generateOtp();

    user.loginOtp = loginOtp;

    user.loginOtpExpires = new Date(
        Date.now() + 10 * 60 * 1000
    );

    user.loginOtpAttempts = 0;
    user.loginOtpLockedUntil = null;

    await user.save();

    await sendOtpEmail(
        user.email,
        loginOtp
    );

    return res.status(200).json({
        success: true,
        message:
            "A verification code has been sent to your email.",
        requiresOtp: true,
        email: user.email,
    });
};

exports.adminCreateUser = async (req, res) => {
    const username = String(req.body.username || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const role = String(req.body.role || "adopter").trim();

    const allowedRoles = [
        "admin",
        "adopter",
        "foster",
        "volunteer",
        "staff",
    ];

    if (!username || !email || !password) {
        const error = new Error(
            "Username, email, and password are required."
        );
        error.statusCode = 400;
        throw error;
    }

    await validatePassword(password);

    if (!allowedRoles.includes(role)) {
        const error = new Error("Invalid user role.");
        error.statusCode = 400;
        throw error;
    }

    const existingUser = await User.findOne({ email });

    if (existingUser) {
        const error = new Error(
            "An account with this email already exists."
        );
        error.statusCode = 409;
        throw error;
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = await User.create({
        username,
        name: username,
        email,
        password: hashedPassword,
        provider: "local",
        role,
        status: "active",
        verified: true,
    });

    return res.status(201).json({
        success: true,
        message: "User created successfully.",
        user: cleanUser(user),
    });
};