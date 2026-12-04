const User = require("../models/User");
const UserCredentials = require("../models/UserCredentials");

// Login data and role live in UserCredentials; who the person is lives in User.
// These helpers join the two so controllers don't repeat the lookup.

const USERNAME_PATTERN = /^[a-z0-9._]{3,30}$/;
const USERNAME_RULE = "Username must be 3–30 letters, numbers, dots or underscores.";

function normalizeUsername(username) {
    return String(username || "").trim().toLowerCase();
}

function splitFullName(fullName) {
    const words = String(fullName || "").trim().split(/\s+/).filter(Boolean);
    return { firstName: words[0] || "", lastName: words.slice(1).join(" ") };
}

function joinFullName(firstName, lastName) {
    return [firstName, lastName].map((part) => String(part || "").trim()).filter(Boolean).join(" ");
}

async function isUsernameTaken(username, exceptUserId = null) {
    const filter = { username: normalizeUsername(username) };
    if (exceptUserId) filter.userId = { $ne: exceptUserId };
    return Boolean(await UserCredentials.exists(filter));
}

// "juan.cruz@gmail.com" -> "juan.cruz", then "juan.cruz2" if taken
async function generateUniqueUsername(email) {
    const fromEmail = String(email || "").split("@")[0].toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, 26);
    const baseUsername = fromEmail.length >= 3 ? fromEmail : `user${fromEmail}`;

    let candidate = baseUsername;
    for (let suffix = 2; await isUsernameTaken(candidate); suffix += 1) {
        candidate = `${baseUsername}${suffix}`;
    }
    return candidate;
}

async function getCredentials(userId, hiddenFields = "") {
    const query = UserCredentials.findOne({ userId });
    return hiddenFields ? query.select(hiddenFields) : query;
}

async function findUserIdsByRole(roles) {
    const roleList = Array.isArray(roles) ? roles : [roles];
    const rows = await UserCredentials.find({ role: { $in: roleList } }).select("userId").lean();
    return rows.map((row) => row.userId);
}

// Changes the role only while it is still fromRole. Returns true when it changed.
async function setRoleByEmail(email, fromRole, toRole) {
    const user = await User.findOne({ email: String(email || "").trim().toLowerCase() }).select("_id").lean();
    if (!user) return false;
    const result = await UserCredentials.updateOne({ userId: user._id, role: fromRole }, { $set: { role: toRole } });
    return result.modifiedCount > 0;
}

// Adds role and username to plain user objects (lean results or populated refs)
async function attachCredentials(users) {
    const list = (Array.isArray(users) ? users : [users]).filter(Boolean);
    if (!list.length) return users;

    const rows = await UserCredentials.find({ userId: { $in: list.map((user) => user._id) } })
        .select("userId role username")
        .lean();
    const byUserId = new Map(rows.map((row) => [String(row.userId), row]));

    list.forEach((user) => {
        const credentials = byUserId.get(String(user._id));
        user.role = credentials?.role || "";
        user.username = credentials?.username || "";
    });
    return users;
}

// Profile fields that are safe to send. Listed, not copied, so leftover
// fields on old user documents (like a password hash) never leak.
const PUBLIC_PROFILE_FIELDS = [
    "_id", "firstName", "lastName", "name", "email", "profileImage", "emailPrefs",
    "status", "roleApplication", "verified", "createdAt", "updatedAt",
];
const PUBLIC_PROFILE_SELECT = PUBLIC_PROFILE_FIELDS.join(" ");

// What the client gets for an account: profile fields plus role and username, no secrets
function accountJson(user, credentials) {
    const source = typeof user.toObject === "function" ? user.toObject() : user;
    const account = Object.fromEntries(PUBLIC_PROFILE_FIELDS.map((field) => [field, source[field]]));
    account.role = credentials?.role || "";
    account.username = credentials?.username || "";
    account.provider = credentials?.provider || "";
    return account;
}

// Where people go when their account needs a person to fix it
const SUPPORT_EMAIL = "rescuebaseteam@gmail.com";
const DEACTIVATED_MESSAGE = `This account has been deactivated. If you think this is a mistake, contact ${SUPPORT_EMAIL}.`;
const CANT_SIGN_IN_MESSAGE = `This account can't sign in. Contact ${SUPPORT_EMAIL}.`;

module.exports = {
    SUPPORT_EMAIL,
    DEACTIVATED_MESSAGE,
    CANT_SIGN_IN_MESSAGE,
    USERNAME_PATTERN,
    USERNAME_RULE,
    normalizeUsername,
    splitFullName,
    joinFullName,
    isUsernameTaken,
    generateUniqueUsername,
    getCredentials,
    findUserIdsByRole,
    setRoleByEmail,
    attachCredentials,
    accountJson,
    PUBLIC_PROFILE_SELECT,
};
