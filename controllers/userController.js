const bcrypt = require("bcrypt");
const User = require("../models/User");
const UserCredentials = require("../models/UserCredentials");
const {
    USERNAME_PATTERN,
    USERNAME_RULE,
    normalizeUsername,
    joinFullName,
    isUsernameTaken,
    findUserIdsByRole,
    attachCredentials,
    accountJson,
    PUBLIC_PROFILE_SELECT,
} = require("../utils/userAccounts");
const Notification = require("../models/Notifications");
const { withdrawOpenApplicationsForUser } = require("../services/applicantNotifier");

const {
    sendRoleApplicationEmail,
} = require("../services/emailService");
const { validatePassword } = require("../utils/passwordPolicy");
const { assertRealEmail } = require("../utils/emailCheck");

const EMAIL_PREF_KEYS = ["adoption", "petAvailable", "foster", "lostFound", "donation", "rescue", "feedback"];

function meError(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

async function findMe(req) {
    const user = await User.findById(req.user?.id);
    const credentials = user ? await UserCredentials.findOne({ userId: user._id }).select("+password") : null;
    if (!user || !credentials) throw meError("Account not found.", 404);
    return { user, credentials };
}

function meResponse(user, credentials) {
    const account = accountJson(user, credentials);
    account.hasPassword = Boolean(credentials.password) || credentials.provider === "local";
    return account;
}

function readNamePart(value, label) {
    const name = String(value).trim();
    if (!name) throw meError(`${label} can't be empty.`);
    if (name.length > 50) throw meError(`${label} is too long (50 characters max).`);
    return name;
}

// GET /api/users/me
exports.getMe = async (req, res) => {
    const { user, credentials } = await findMe(req);
    return res.status(200).json({ success: true, user: meResponse(user, credentials) });
};

// PATCH /api/users/me  { firstName, lastName, username, profileImage }
exports.updateMe = async (req, res) => {
    const { user, credentials } = await findMe(req);

    if (req.body.firstName !== undefined) user.firstName = readNamePart(req.body.firstName, "First name");
    if (req.body.lastName !== undefined) user.lastName = readNamePart(req.body.lastName, "Last name");
    user.name = joinFullName(user.firstName, user.lastName);

    if (req.body.username !== undefined) {
        const username = normalizeUsername(req.body.username);
        if (!USERNAME_PATTERN.test(username)) throw meError(USERNAME_RULE);
        if (await isUsernameTaken(username, user._id)) throw meError("That username is already taken.", 409);
        credentials.username = username;
    }

    if (req.body.profileImage !== undefined) {
        const image = String(req.body.profileImage).trim();
        if (image && !/^https:\/\//.test(image)) throw meError("Profile photo must be an uploaded image link.");
        user.profileImage = image;
    }

    await Promise.all([user.save(), credentials.save()]);
    return res.status(200).json({ success: true, message: "Profile updated.", user: meResponse(user, credentials) });
};

// PATCH /api/users/me/password  { currentPassword, newPassword }
exports.changeMyPassword = async (req, res) => {
    const { user, credentials } = await findMe(req);
    const currentPassword = String(req.body.currentPassword || "");
    const newPassword = String(req.body.newPassword || "");

    if (credentials.password) {
        const ok = await bcrypt.compare(currentPassword, credentials.password);
        if (!ok) throw meError("Your current password is incorrect.", 401);
    }

    if (currentPassword && currentPassword === newPassword) {
        throw meError("Your new password must be different from the current one.");
    }

    await validatePassword(newPassword);

    credentials.password = await bcrypt.hash(newPassword, 10);
    if (credentials.provider !== "local" && !credentials.firebaseUid) credentials.provider = "local";
    await credentials.save();

    return res.status(200).json({ success: true, message: "Password changed.", user: meResponse(user, credentials) });
};

// PATCH /api/users/me/notifications  { emailPrefs: { adoption: true, ... } }
exports.updateMyNotifications = async (req, res) => {
    const { user, credentials } = await findMe(req);
    const prefs = req.body?.emailPrefs;

    if (!prefs || typeof prefs !== "object") throw meError("Send your email choices as emailPrefs.");

    EMAIL_PREF_KEYS.forEach((key) => {
        if (typeof prefs[key] === "boolean") {
            user.set(`emailPrefs.${key}`, prefs[key]);
        }
    });

    await user.save();
    return res.status(200).json({ success: true, message: "Notification settings saved.", user: meResponse(user, credentials) });
};

exports.getAllUsers = async (req, res) => {
    const users = await attachCredentials(await User.find().select(PUBLIC_PROFILE_SELECT).sort({ createdAt: -1 }).lean());

    return res.status(200).json({
        success: true,
        users,
    });
};


// Only returns name + role, so staff can see it without exposing account details.
exports.getStaffList = async (req, res) => {
    const staff = await attachCredentials(await User.find({
        _id: { $in: await findUserIdsByRole(["staff", "admin"]) },
        status: "active",
    })
        .select("name")
        .sort({ name: 1 })
        .lean());
    staff.sort((a, b) => (a.role === b.role ? 0 : a.role === "staff" ? -1 : 1));

    return res.status(200).json({
        success: true,
        staff: staff.map((user) => ({
            _id: user._id,
            name: user.name || user.username || "Unnamed",
            role: user.role,
        })),
    });
};

// Active volunteers for the Rescue page dropdown (admin and staff)
exports.getVolunteerList = async (req, res) => {
    // ?includeStaff=1 also lists staff (used when assigning rescue tasks)
    const roles = String(req.query.includeStaff || "") === "1" ? ["volunteer", "staff"] : ["volunteer"];

    const volunteers = await attachCredentials(await User.find({
        _id: { $in: await findUserIdsByRole(roles) },
        status: { $in: ["active", null] },
    })
        .select("name email")
        .sort({ name: 1 })
        .lean());

    return res.status(200).json({
        success: true,
        volunteers: volunteers.map((user) => ({
            _id: user._id,
            name: user.name || user.username || "Unnamed",
            username: user.username,
            email: user.email,
            role: user.role,
        })),
    });
};

const USER_EDIT_FIELDS = ["firstName", "lastName", "status", "verified", "profileImage"];
const CREDENTIAL_EDIT_FIELDS = ["username", "role"];
const ALLOWED_ROLES = ["admin", "adopter", "foster", "volunteer", "staff"];

function pickFields(body, fields) {
    return Object.fromEntries(fields.filter((field) => body[field] !== undefined).map((field) => [field, body[field]]));
}

exports.updateUser = async (req, res) => {
    const userUpdates = pickFields(req.body, USER_EDIT_FIELDS);
    const credentialUpdates = pickFields(req.body, CREDENTIAL_EDIT_FIELDS);

    if (!Object.keys(userUpdates).length && !Object.keys(credentialUpdates).length) {
        throw meError("No valid fields provided for this update.");
    }

    // Admin safety: you can't change your own role or disable yourself,
    // and the last active admin can't be demoted or disabled
    const target = await User.findById(req.params.id);
    const targetCredentials = target ? await UserCredentials.findOne({ userId: target._id }) : null;

    if (!target || !targetCredentials) throw meError("User not found.", 404);

    const isSelf = String(req.user?.id || "") === String(target._id);
    const newRole = credentialUpdates.role !== undefined
        ? String(credentialUpdates.role).trim().toLowerCase()
        : targetCredentials.role;
    const newStatus = userUpdates.status !== undefined
        ? String(userUpdates.status).trim().toLowerCase()
        : target.status;

    if (!ALLOWED_ROLES.includes(newRole)) throw meError("Invalid user role.");

    if (isSelf && newRole !== targetCredentials.role) {
        throw meError("You can't change your own role. Ask another admin.");
    }

    if (isSelf && newStatus !== "active") throw meError("You can't deactivate your own account.");

    const losingAdmin =
        targetCredentials.role === "admin" &&
        target.status === "active" &&
        (newRole !== "admin" || newStatus !== "active");

    if (losingAdmin) {
        const otherAdmins = await User.countDocuments({
            _id: { $ne: target._id, $in: await findUserIdsByRole("admin") },
            status: { $in: ["active", null] }, // older accounts may have no status saved
        });

        if (otherAdmins === 0) throw meError("This is the only active admin. Make another admin first.");
    }

    if (credentialUpdates.username !== undefined) {
        const username = normalizeUsername(credentialUpdates.username);
        if (!USERNAME_PATTERN.test(username)) throw meError(USERNAME_RULE);
        if (await isUsernameTaken(username, target._id)) throw meError("That username is already taken.", 409);
        targetCredentials.username = username;
    }

    if (userUpdates.firstName !== undefined) userUpdates.firstName = readNamePart(userUpdates.firstName, "First name");
    if (userUpdates.lastName !== undefined) userUpdates.lastName = readNamePart(userUpdates.lastName, "Last name");

    target.set(userUpdates);
    target.name = joinFullName(target.firstName, target.lastName);
    targetCredentials.role = newRole;

    await target.validate();
    await targetCredentials.validate();
    await Promise.all([target.save(), targetCredentials.save()]);

    return res.status(200).json({
        success: true,
        message: "User updated successfully.",
        user: accountJson(target, targetCredentials),
    });
};

exports.adminCreateUser = async (req, res) => {
    const firstName = readNamePart(req.body.firstName || "", "First name");
    const lastName = readNamePart(req.body.lastName || "", "Last name");
    const username = normalizeUsername(req.body.username);
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const role = String(req.body.role || "adopter").trim().toLowerCase();

    if (!USERNAME_PATTERN.test(username)) throw meError(USERNAME_RULE);
    if (!email || !password) throw meError("Email and password are required.");

    // Staff-made accounts skip the email code, so the email must look real here too
    await assertRealEmail(email);

    if (password.length < 6) throw meError("Password must be at least 6 characters.");

    if (!ALLOWED_ROLES.includes(role)) throw meError("Invalid user role.");

    if (await User.exists({ email })) throw meError("An account with this email already exists.", 409);
    if (await isUsernameTaken(username)) throw meError("That username is already taken.", 409);

    const user = await User.create({
        firstName,
        lastName,
        name: joinFullName(firstName, lastName),
        email,
        status: "active",
        verified: true,
    });

    let credentials;
    try {
        credentials = await UserCredentials.create({
            userId: user._id,
            username,
            password: await bcrypt.hash(password, 10),
            provider: "local",
            role,
        });
    } catch (error) {
        await User.deleteOne({ _id: user._id });
        throw error;
    }

    return res.status(201).json({
        success: true,
        message: "User created successfully.",
        user: accountJson(user, credentials),
    });
};

exports.deactivateUser = async (req, res) => {
    const { id } = req.params;

    if (req.user?.id === id || req.user?._id?.toString() === id) {
        const error = new Error(
            "You cannot deactivate your own account."
        );
        error.statusCode = 400;
        throw error;
    }

    const user = await User.findById(id);

    if (!user) {
        const error = new Error("User not found.");
        error.statusCode = 404;
        throw error;
    }

    if (user.status === "disabled") {
        const error = new Error("This user is already deactivated.");
        error.statusCode = 400;
        throw error;
    }

    user.status = "disabled";
    await user.save();

    await withdrawOpenApplicationsForUser(user._id);

    return res.status(200).json({
        success: true,
        message: "User deactivated successfully.",
    });
};

exports.submitRoleApplication = async (req, res) => {
    try {
        const userId = req.user.id || req.user._id;
        const { targetRole, reason } = req.body;

        // Foster now applies through the full foster form
        if (targetRole !== "volunteer") {
            return res.status(400).json({
                success: false,
                message: "Invalid application role.",
            });
        }

        if (!reason || !reason.trim()) {
            return res.status(400).json({
                success: false,
                message: "Application reason is required.",
            });
        }

        const user = await User.findById(userId);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found.",
            });
        }

        if (req.user.role !== "adopter") {
            return res.status(403).json({
                success: false,
                message: "Only adopters can submit role applications.",
            });
        }

        if (user.roleApplication?.status === "pending") {
            return res.status(400).json({
                success: false,
                message: "You already have a pending application.",
            });
        }

        user.roleApplication = {
            targetRole,
            status: "pending",
            reason: reason.trim(),
            rejectionReason: "",
            submittedAt: new Date(),
            reviewedAt: null,
            reviewedBy: null,
        };

        await user.save();

        try {
            const adminIds = await findUserIdsByRole("admin");

            if (adminIds.length) {
                await Notification.insertMany(
                    adminIds.map((adminId) => ({
                        user: adminId,
                        title: "New volunteer application",
                        message: `${user.name || user.username || "A user"} applied to become a volunteer.`,
                        type: "role_application",
                    }))
                );
            }
        } catch (notifyError) {
            console.error("Notify admins of role application error:", notifyError);
        }
        
        return res.status(201).json({
            success: true,
            message: "Role application submitted successfully.",
            application: user.roleApplication,
        });
    } catch (error) {
        console.error("Submit role application error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to submit role application.",
        });
    }
};

exports.getMyRoleApplication = async (req, res) => {
    try {
        const userId = req.user.id || req.user._id;

        const user = await User.findById(userId).select("roleApplication");

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found.",
            });
        }

        return res.json({
            success: true,
            application: user.roleApplication || null,
        });
    } catch (error) {
        console.error("Get role application error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load role application.",
        });
    }
};

exports.reviewRoleApplication = async (req, res) => {
    try {
        const { id } = req.params;
        const { decision, rejectionReason = "" } = req.body;

        if (!["approved", "rejected"].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: "Invalid review decision.",
            });
        }

        if (
            decision === "rejected" &&
            !String(rejectionReason).trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "A rejection reason is required.",
            });
        }

        const user = await User.findById(id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found.",
            });
        }

        if (user.roleApplication?.status !== "pending") {
            return res.status(400).json({
                success: false,
                message: "This application is not pending.",
            });
        }

        const applicationRole =
            user.roleApplication.targetRole;

        if (decision === "approved") {
            await UserCredentials.updateOne({ userId: user._id }, { $set: { role: applicationRole } });
            user.roleApplication.status = "approved";
            user.roleApplication.rejectionReason = "";
        } else {
            user.roleApplication.status = "rejected";
            user.roleApplication.rejectionReason =
                String(rejectionReason).trim();
        }

        user.roleApplication.reviewedAt = new Date();
        user.roleApplication.reviewedBy =
            req.user.id || req.user._id;

        await user.save();

        // The decision is already saved: a failed notification or email
        // is only logged so the admin doesn't see a false error
        try {
            await Notification.create({
                user: user._id,
                title:
                    decision === "approved"
                        ? "Role application approved"
                        : "Role application not approved",
                message:
                    decision === "approved"
                        ? `Your application to become a ${applicationRole} has been approved. Please log out and log in again to open your ${applicationRole} dashboard.`
                        : `Your application to become a ${applicationRole} was rejected. Reason: ${String(
                              rejectionReason
                          ).trim()}`,
                type: "role_application",
            });
        } catch (notifyError) {
            console.error("Role application notification error:", notifyError.message);
        }

        if (user.email) {
            try {
                await sendRoleApplicationEmail(
                    user.email,
                    decision,
                    applicationRole,
                    rejectionReason
                );
            } catch (emailError) {
                console.error("Role application email error:", emailError.message);
            }
        }

        return res.json({
            success: true,
            message: `Application ${decision} successfully.`,
            application: user.roleApplication,
            role: decision === "approved" ? applicationRole : undefined,
        });
    } catch (error) {
        console.error(
            "Review role application error:",
            error
        );

        return res.status(500).json({
            success: false,
            message: "Failed to review role application.",
        });
    }
};