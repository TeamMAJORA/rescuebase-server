const bcrypt = require("bcrypt");
const User = require("../models/User");
const UserCredentials = require("../models/UserCredentials");
const generateOtp = require("../utils/generateOtp");
const generateToken = require("../utils/generateToken");
const { getGlobalSettings } = require("../utils/globalSettings");
const { validatePassword } = require("../utils/passwordPolicy");
const { assertRealEmail } = require("../utils/emailCheck");
const { COOKIE_NAME, isTrustedDevice, registerTrustedDevice } = require("../utils/trsutedDevice");
const {
    USERNAME_PATTERN,
    USERNAME_RULE,
    normalizeUsername,
    splitFullName,
    joinFullName,
    isUsernameTaken,
    generateUniqueUsername,
    accountJson,
    DEACTIVATED_MESSAGE,
    CANT_SIGN_IN_MESSAGE,
} = require("../utils/userAccounts");

const {
    sendOtpEmail, sendPasswordResetEmail
} = require("../services/emailService");

const INVALID_LOGIN_MESSAGE = "Invalid username/email or password.";
const RESET_SENT_MESSAGE = "If an account is associated with this email, password reset instructions have been sent.";

const OTP_FIELDS = "+emailOtp +emailOtpExpires +emailOtpAttempts +emailOtpLockedUntil";
const LOGIN_OTP_FIELDS = "+loginOtp +loginOtpExpires +loginOtpAttempts +loginOtpLockedUntil";
const RESET_FIELDS = "+passwordResetToken +passwordResetExpires +passwordResetAttempts +passwordResetLockedUntil";
const PASSWORD_LOGIN_FIELDS = "+password +passwordLoginAttempts +passwordLoginLockedUntil";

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

function httpError(message, statusCode) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function triesLeftText(triesLeft) {
    return `${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left.`;
}

const cleanEmail = (value) => String(value || "").trim().toLowerCase();

// hiddenFields: "+field" paths that the model leaves out by default (password, codes)
const findCredentials = (filter, hiddenFields = "") =>
    hiddenFields ? UserCredentials.findOne(filter).select(hiddenFields) : UserCredentials.findOne(filter);

async function findAccountByEmail(email, hiddenFields = "") {
    const user = await User.findOne({ email });
    if (!user) return { user: null, credentials: null };
    return { user, credentials: await findCredentials({ userId: user._id }, hiddenFields) };
}

// Login accepts a username or an email
async function findAccountByLogin(login, hiddenFields) {
    const identifier = String(login || "").trim().toLowerCase();
    if (!identifier) return { user: null, credentials: null };
    if (identifier.includes("@")) return findAccountByEmail(identifier, hiddenFields);

    const credentials = await findCredentials({ username: identifier }, hiddenFields);
    const user = credentials ? await User.findById(credentials.userId) : null;
    return { user, credentials: user ? credentials : null };
}

async function signedInResponse(res, user, credentials, message, extra = {}) {
    const settings = await getGlobalSettings();
    const token = generateToken(user, credentials.role, settings.security.sessionTimeoutMinutes);
    return res.status(200).json({
        success: true,
        message,
        ...extra,
        token,
        user: accountJson(user, credentials),
    });
}

async function readSignupName(body) {
    const firstName = String(body.firstName || "").trim();
    const lastName = String(body.lastName || "").trim();
    if (!firstName) throw httpError("First name is required.", 400);
    if (!lastName) throw httpError("Last name is required.", 400);
    if (firstName.length > 50 || lastName.length > 50) throw httpError("Names can be up to 50 characters.", 400);
    return { firstName, lastName };
}

exports.emailSignup = async (req, res) => {
    const { firstName, lastName } = await readSignupName(req.body);
    const username = normalizeUsername(req.body.username);
    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");
    const confirmPassword = String(req.body.confirmPassword || "");

    if (!USERNAME_PATTERN.test(username)) throw httpError(USERNAME_RULE, 400);
    if (!email) throw httpError("Email is required.", 400);

    // Format, provider typos ("mgail.cmo") and a domain that can actually receive the code
    await assertRealEmail(email);

    if (!password) throw httpError("Password is required.", 400);
    if (!confirmPassword) throw httpError("Please confirm your password.", 400);
    if (password !== confirmPassword) throw httpError("Passwords do not match.", 400);

    await validatePassword(password);

    const { user: existingUser, credentials: existingCredentials } = await findAccountByEmail(email, OTP_FIELDS);

    if (existingUser && !existingUser.verified && isLocked(existingCredentials?.emailOtpLockedUntil)) {
        throw lockedError(existingCredentials.emailOtpLockedUntil);
    }

    // Already has an account: carry on as a log in with the same email and password
    if (existingUser?.verified) {
        req.body.login = email;
        return exports.emailLogin(req, res);
    }

    if (existingCredentials?.provider === "google") {
        throw httpError("This email is already registered with Google Sign-In.", 409);
    }

    if (await isUsernameTaken(username, existingUser?._id)) throw httpError("That username is already taken.", 409);

    const otp = generateOtp();
    const unverifiedFields = {
        firstName,
        lastName,
        name: joinFullName(firstName, lastName),
        email,
        status: "active",
        verified: false,
    };
    const credentialFields = {
        username,
        password: await bcrypt.hash(password, 10),
        provider: "local",
        role: "adopter",
        emailOtp: otp,
        emailOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
        emailOtpAttempts: 0,
    };

    let user = existingUser;
    let credentials = existingCredentials;

    if (user) {
        user.set(unverifiedFields);
        await user.save();
    } else {
        user = await User.create(unverifiedFields);
    }

    try {
        if (credentials) {
            credentials.set(credentialFields);
            await credentials.save();
        } else {
            credentials = await UserCredentials.create({ userId: user._id, ...credentialFields });
        }
    } catch (error) {
        // Never leave a new user without credentials: it could neither log in nor sign up again
        if (!existingUser) await User.deleteOne({ _id: user._id });
        throw error;
    }

    await sendOtpEmail(email, otp);

    return res.status(201).json({
        success: true,
        message: "Signup successful. Please check your email for the OTP Code.",
        email,
        user: accountJson(user, credentials),
    });
};

exports.verifyOtp = async (req, res) => {
    const email = cleanEmail(req.body.email);
    const otp = String(req.body.otp || "").trim();

    if (!email) throw httpError("Email is required.", 400);
    if (!otp) throw httpError("OTP is required.", 400);

    const { user, credentials } = await findAccountByEmail(email, OTP_FIELDS);

    if (!user || !credentials) throw httpError("User not found.", 404);

    if (!user.verified && isLocked(credentials.emailOtpLockedUntil)) {
        throw lockedError(credentials.emailOtpLockedUntil);
    }

    if (user.verified) {
        return res.json({
            success: true,
            message: "Account is already verified.",
            user: accountJson(user, credentials),
        });
    }

    if (!credentials.emailOtp || !credentials.emailOtpExpires) {
        throw httpError("No OTP Found. Please request a new code.", 400);
    }

    if (credentials.emailOtpExpires < new Date()) {
        throw httpError("OTP Expired. Please request a new code.", 400);
    }

    const { maxLoginAttempts, lockoutMinutes } = (await getGlobalSettings()).security;

    if (credentials.emailOtp !== otp) {
        credentials.emailOtpAttempts = (credentials.emailOtpAttempts || 0) + 1;

        if (credentials.emailOtpAttempts >= maxLoginAttempts) {
            credentials.emailOtp = "";
            credentials.emailOtpExpires = null;
            credentials.emailOtpLockedUntil = new Date(Date.now() + lockoutMinutes * 60 * 1000);
            await credentials.save();
            throw lockedError(credentials.emailOtpLockedUntil);
        }

        await credentials.save();
        throw httpError(`Invalid OTP. ${triesLeftText(maxLoginAttempts - credentials.emailOtpAttempts)}`, 400);
    }

    user.verified = true;
    await user.save();

    credentials.emailOtp = "";
    credentials.emailOtpExpires = null;
    credentials.emailOtpAttempts = 0;
    credentials.emailOtpLockedUntil = null;
    await credentials.save();

    // The email code proves this browser too, so the next login skips the code
    await registerTrustedDevice(credentials, req, res);

    return signedInResponse(res, user, credentials, "Email verified successfully.", { trustedDevice: true });
};

exports.resendOtp = async (req, res) => {
    const email = cleanEmail(req.body.email);

    if (!email) throw httpError("Email is required.", 400);

    const { user, credentials } = await findAccountByEmail(email, OTP_FIELDS);

    if (!user || !credentials) throw httpError("User not found.", 404);
    if (user.verified) throw httpError("Account is already verified.", 400);
    if (isLocked(credentials.emailOtpLockedUntil)) throw lockedError(credentials.emailOtpLockedUntil);

    const otp = generateOtp();
    credentials.emailOtp = otp;
    credentials.emailOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
    credentials.emailOtpAttempts = 0;
    await credentials.save();
    await sendOtpEmail(email, otp);

    return res.status(200).json({
        success: true,
        message: "We sent a new code to your email.",
    });
};

// Login with an email that has no account: same checks as sign-up, then the sign-up code is emailed
async function createAccountFromLogin(res, email, password) {
    await assertRealEmail(email);
    await validatePassword(password);

    const otp = generateOtp();
    const user = await User.create({ email, status: "active", verified: false });

    try {
        await UserCredentials.create({
            userId: user._id,
            username: await generateUniqueUsername(email),
            password: await bcrypt.hash(password, 10),
            provider: "local",
            role: "adopter",
            emailOtp: otp,
            emailOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
            emailOtpAttempts: 0,
        });
    } catch (error) {
        await User.deleteOne({ _id: user._id });
        throw error;
    }

    await sendOtpEmail(email, otp);

    return res.status(201).json({
        success: true,
        message: "We made you an account. Enter the code we emailed to finish.",
        accountCreated: true,
        requiresOtp: true,
        email,
    });
}

// POST /api/auth/email/login  { login: username or email, password }
// An email with no account creates one, so people never have to find the sign-up page.
exports.emailLogin = async (req, res) => {
    const password = String(req.body.password || "");

    const settings = await getGlobalSettings();
    const { maxLoginAttempts, lockoutMinutes } = settings.security;

    const login = String(req.body.login || "").trim().toLowerCase();
    const { user, credentials } = await findAccountByLogin(login, `${PASSWORD_LOGIN_FIELDS} ${LOGIN_OTP_FIELDS} ${OTP_FIELDS}`);

    // No account for this email yet: make one instead of failing (names are added later in Settings)
    if (!user && login.includes("@")) return createAccountFromLogin(res, login, password);

    if (!user) throw httpError(INVALID_LOGIN_MESSAGE, 401);
    // The account exists but its login data is missing: only a person can fix that
    if (!credentials) throw httpError(CANT_SIGN_IN_MESSAGE, 409);

    if (credentials.provider === "google" && !credentials.password) {
        throw httpError("This email signs in with Google. Use Continue with Google.", 400);
    }

    if (isLocked(credentials.passwordLoginLockedUntil)) {
        throw httpError("Too many failed login attempts. Please try again later.", 429);
    }

    if (credentials.passwordLoginLockedUntil) {
        credentials.passwordLoginLockedUntil = null;
        credentials.passwordLoginAttempts = 0;
    }

    const passwordMatches = await bcrypt.compare(password, credentials.password || "");

    if (!passwordMatches) {
        credentials.passwordLoginAttempts = (credentials.passwordLoginAttempts || 0) + 1;

        if (credentials.passwordLoginAttempts >= maxLoginAttempts) {
            credentials.passwordLoginLockedUntil = new Date(Date.now() + lockoutMinutes * 60 * 1000);
        }

        await credentials.save();

        throw httpError(
            credentials.passwordLoginLockedUntil
                ? "Too many failed login attempts. Your account is temporarily locked."
                : INVALID_LOGIN_MESSAGE,
            credentials.passwordLoginLockedUntil ? 429 : 401
        );
    }

    // Email never confirmed (e.g. the code step was closed): send a fresh code and carry on
    if (!user.verified) {
        if (isLocked(credentials.emailOtpLockedUntil)) throw lockedError(credentials.emailOtpLockedUntil);
        const otp = generateOtp();
        credentials.emailOtp = otp;
        credentials.emailOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
        credentials.emailOtpAttempts = 0;
        credentials.passwordLoginAttempts = 0;
        credentials.passwordLoginLockedUntil = null;
        await credentials.save();
        await sendOtpEmail(user.email, otp);
        return res.status(200).json({
            success: true,
            message: "Enter the code we emailed to finish setting up your account.",
            accountCreated: true,
            requiresOtp: true,
            email: user.email,
        });
    }

    if (user.status === "disabled") throw httpError(DEACTIVATED_MESSAGE, 403);

    credentials.passwordLoginAttempts = 0;
    credentials.passwordLoginLockedUntil = null;

    // Locked after too many wrong codes: logging in again must not hand out a fresh code
    if (isLocked(credentials.loginOtpLockedUntil)) {
        await credentials.save();
        throw lockedError(credentials.loginOtpLockedUntil);
    }

    if (await isTrustedDevice(credentials, req.cookies?.[COOKIE_NAME])) {
        await credentials.save();
        return signedInResponse(res, user, credentials, "Login successful.", {
            requiresOtp: false,
            trustedDevice: true,
        });
    }

    const loginOtp = generateOtp();
    credentials.loginOtp = loginOtp;
    credentials.loginOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
    credentials.loginOtpAttempts = 0;
    credentials.loginOtpLockedUntil = null;
    await credentials.save();
    await sendOtpEmail(user.email, loginOtp);

    // The code step needs the email even when the person typed their username
    return res.status(200).json({
        success: true,
        message: "Login successful.",
        requiresOtp: true,
        email: user.email,
    });
};

exports.verifyLoginOtp = async (req, res) => {
    const email = cleanEmail(req.body.email);
    const otp = String(req.body.otp || "").trim();

    if (!email || !otp) throw httpError("Email and OTP are required.", 400);

    const { maxLoginAttempts, lockoutMinutes } = (await getGlobalSettings()).security;

    const { user, credentials } = await findAccountByEmail(email, LOGIN_OTP_FIELDS);

    if (!user || !credentials) throw httpError("Invalid OTP.", 401);

    if (isLocked(credentials.loginOtpLockedUntil)) throw lockedError(credentials.loginOtpLockedUntil);

    if (credentials.loginOtpLockedUntil) {
        credentials.loginOtpLockedUntil = null;
        credentials.loginOtpAttempts = 0;
    }

    if (!credentials.loginOtp || !credentials.loginOtpExpires) {
        throw httpError("No active login OTP found. Please log in again.", 400);
    }

    if (credentials.loginOtpExpires < new Date()) {
        credentials.loginOtp = "";
        credentials.loginOtpExpires = null;
        credentials.loginOtpAttempts = 0;
        credentials.loginOtpLockedUntil = null;
        await credentials.save();
        throw httpError("Login OTP has expired. Please log in again.", 400);
    }

    if (credentials.loginOtp !== otp) {
        credentials.loginOtpAttempts = (credentials.loginOtpAttempts || 0) + 1;

        if (credentials.loginOtpAttempts >= maxLoginAttempts) {
            credentials.loginOtp = "";
            credentials.loginOtpExpires = null;
            credentials.loginOtpLockedUntil = new Date(Date.now() + lockoutMinutes * 60 * 1000);
            await credentials.save();
            throw lockedError(credentials.loginOtpLockedUntil);
        }

        await credentials.save();
        throw httpError(`Invalid OTP. ${triesLeftText(maxLoginAttempts - credentials.loginOtpAttempts)}`, 401);
    }

    credentials.loginOtp = "";
    credentials.loginOtpExpires = null;
    credentials.loginOtpAttempts = 0;
    credentials.loginOtpLockedUntil = null;

    await registerTrustedDevice(credentials, req, res);

    return signedInResponse(res, user, credentials, "Login successful.", { trustedDevice: true });
};

exports.forgotPassword = async (req, res) => {
    const email = cleanEmail(req.body.email);

    if (!email) throw httpError("Email is required.", 400);

    const { user, credentials } = await findAccountByEmail(email, `+password ${RESET_FIELDS}`);

    if (credentials && isLocked(credentials.passwordResetLockedUntil)) {
        throw lockedError(credentials.passwordResetLockedUntil);
    }

    const isGoogleOnly = credentials?.provider === "google" && !credentials.password;

    if (!user || !credentials || isGoogleOnly) {
        return res.status(200).json({ success: true, message: RESET_SENT_MESSAGE });
    }

    const resetOtp = generateOtp();

    credentials.passwordResetToken = resetOtp;
    credentials.passwordResetExpires = new Date(Date.now() + 15 * 60 * 1000);
    credentials.passwordResetAttempts = 0;
    await credentials.save();

    await sendPasswordResetEmail(user.email, resetOtp);

    return res.status(200).json({ success: true, message: RESET_SENT_MESSAGE });
};

exports.resetPassword = async (req, res) => {
    const otp = String(req.body.otp || "").trim();
    const password = String(req.body.password || "");
    const confirmPassword = String(req.body.confirmPassword || "");

    if (!otp) throw httpError("Password reset OTP is required.", 400);
    if (!password) throw httpError("Password is required.", 400);
    if (!confirmPassword) throw httpError("Please confirm your password.", 400);
    if (password !== confirmPassword) throw httpError("Passwords do not match.", 400);

    await validatePassword(password);

    // The code is checked against this email's account only, and wrong codes count toward the lock
    const email = cleanEmail(req.body.email);
    if (!email) throw httpError("Email is required.", 400);

    const { user, credentials } = await findAccountByEmail(email, `+password ${RESET_FIELDS} ${LOGIN_OTP_FIELDS}`);

    if (credentials && isLocked(credentials.passwordResetLockedUntil)) {
        throw lockedError(credentials.passwordResetLockedUntil);
    }

    const hasLiveCode = Boolean(credentials?.passwordResetToken && credentials.passwordResetExpires > new Date());
    if (!user || !hasLiveCode) throw httpError("Invalid or expired password reset OTP.", 400);

    if (credentials.passwordResetToken !== otp) {
        const { maxLoginAttempts, lockoutMinutes } = (await getGlobalSettings()).security;
        credentials.passwordResetAttempts = (credentials.passwordResetAttempts || 0) + 1;

        if (credentials.passwordResetAttempts >= maxLoginAttempts) {
            credentials.passwordResetToken = "";
            credentials.passwordResetExpires = null;
            credentials.passwordResetLockedUntil = new Date(Date.now() + lockoutMinutes * 60 * 1000);
            await credentials.save();
            throw lockedError(credentials.passwordResetLockedUntil);
        }

        await credentials.save();
        throw httpError(
            `Invalid or expired password reset OTP. ${triesLeftText(maxLoginAttempts - credentials.passwordResetAttempts)}`,
            400
        );
    }

    credentials.password = await bcrypt.hash(password, 10);
    credentials.provider = "local";

    credentials.passwordResetToken = "";
    credentials.passwordResetExpires = null;
    credentials.passwordResetAttempts = 0;
    credentials.passwordResetLockedUntil = null;

    credentials.loginOtp = "";
    credentials.loginOtpExpires = null;
    credentials.loginOtpAttempts = 0;
    credentials.loginOtpLockedUntil = null;
    await credentials.save();

    user.verified = true;
    await user.save();

    return res.status(200).json({
        success: true,
        message: "Password reset successfully. You can now login.",
    });
};

function readFirebaseUser(req) {
    const firebaseUser = req.firebaseUser;
    if (!firebaseUser) throw httpError("Firebase authentication information is missing", 401);

    const firebaseUid = firebaseUser.uid;
    const email = cleanEmail(firebaseUser.email);
    if (!firebaseUid || !email) throw httpError("Required Google account information is missing.", 400);

    return { firebaseUser, firebaseUid, email };
}

async function findAccountByGoogle(firebaseUid, email, hiddenFields = "") {
    const credentialsByUid = await findCredentials({ firebaseUid }, hiddenFields);
    if (credentialsByUid) {
        return { user: await User.findById(credentialsByUid.userId), credentials: credentialsByUid };
    }
    return findAccountByEmail(email, hiddenFields);
}

async function createGoogleAccount(res, firebaseUser, firebaseUid, email) {
    const fullName = String(firebaseUser.name || "").trim();
    const user = await User.create({
        ...splitFullName(fullName),
        name: fullName,
        email,
        profileImage: String(firebaseUser.picture || "").trim(),
        status: "active",
    });

    let credentials;
    try {
        credentials = await UserCredentials.create({
            userId: user._id,
            username: await generateUniqueUsername(email),
            firebaseUid,
            provider: "google",
            role: "adopter",
        });
    } catch (error) {
        await User.deleteOne({ _id: user._id });
        throw error;
    }

    return signedInResponse(res, user, credentials, "Signup successful");
}

// Sign up and log in with Google are the same: an existing account logs in, a new one is made
exports.googleSignup = (req, res) => exports.googleLogin(req, res);

exports.googleLogin = async (req, res) => {
    const { firebaseUser, firebaseUid, email } = readFirebaseUser(req);

    const { user, credentials } = await findAccountByGoogle(firebaseUid, email, LOGIN_OTP_FIELDS);

    // First Google login makes the account (Google already proved the email)
    if (!user) return createGoogleAccount(res, firebaseUser, firebaseUid, email);
    if (!credentials) throw httpError(CANT_SIGN_IN_MESSAGE, 409);

    if (user.status === "disabled") throw httpError(DEACTIVATED_MESSAGE, 403);

    if (await isTrustedDevice(credentials, req.cookies?.[COOKIE_NAME])) {
        return signedInResponse(res, user, credentials, "Login successful.", {
            requiresOtp: false,
            trustedDevice: true,
        });
    }

    if (isLocked(credentials.loginOtpLockedUntil)) throw lockedError(credentials.loginOtpLockedUntil);

    const loginOtp = generateOtp();
    credentials.loginOtp = loginOtp;
    credentials.loginOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
    credentials.loginOtpAttempts = 0;
    credentials.loginOtpLockedUntil = null;
    await credentials.save();

    await sendOtpEmail(user.email, loginOtp);

    return res.status(200).json({
        success: true,
        message: "A verification code has been sent to your email.",
        requiresOtp: true,
        email: user.email,
    });
};
