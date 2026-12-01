// One-time move of login data from users into usercredentials,
// and split of the old "name" into firstName / lastName.
// Run once after updating: node scripts/migrateUserCredentials.js
// Run it BEFORE starting the updated server: the new code reads login data only from usercredentials.
// Safe to run again: users that already have credentials are skipped.
// Moved fields (password, role, codes...) are then removed from users.

const dotenv = require("dotenv");
const mongoose = require("mongoose");
const UserCredentials = require("../models/UserCredentials");

dotenv.config();

const MOVED_FIELDS = [
    "username", "password", "role", "provider", "firebaseUid",
    "emailOtp", "emailOtpExpires", "emailOtpAttempts", "emailOtpLockedUntil",
    "loginOtp", "loginOtpExpires", "loginOtpAttempts", "loginOtpLockedUntil",
    "passwordResetToken", "passwordResetExpires", "passwordResetAttempts", "passwordResetLockedUntil",
    "passwordLoginAttempts", "passwordLoginLockedUntil",
    "trustedDevices",
];
const CREDENTIAL_FIELDS = MOVED_FIELDS.filter((field) => field !== "username");

// First word becomes firstName, the rest lastName ("Juan dela Cruz" -> "Juan" / "dela Cruz").
// Two-word first names ("Maria Clara Santos") need fixing by hand afterwards.
function splitFullName(fullName) {
    const words = String(fullName || "").trim().split(/\s+/).filter(Boolean);
    return { firstName: words[0] || "", lastName: words.slice(1).join(" ") };
}

// Keeps a username the person already picked in their profile; otherwise builds one from the email.
// (Sign-up used to save the full name as username, so those fail the pattern and get rebuilt.)
function makeBaseUsername(user) {
    const existing = String(user.username || "").trim().toLowerCase();
    if (/^[a-z0-9._]{3,30}$/.test(existing)) return existing;

    const fromEmail = String(user.email || "").split("@")[0];
    const cleaned = fromEmail.toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, 26);
    return cleaned.length >= 3 ? cleaned : `user${cleaned}`;
}

function pickFreeUsername(baseUsername, takenUsernames) {
    let candidate = baseUsername;
    for (let suffix = 2; takenUsernames.has(candidate); suffix += 1) {
        candidate = `${baseUsername}${suffix}`;
    }
    takenUsernames.add(candidate);
    return candidate;
}

async function migrateUserCredentials() {
    await mongoose.connect(process.env.MONGO_URI);
    await UserCredentials.syncIndexes();

    const users = mongoose.connection.db.collection("users");
    const existingCredentials = await UserCredentials.find({}, "userId username").lean();
    const migratedUserIds = new Set(existingCredentials.map((row) => String(row.userId)));
    const takenUsernames = new Set(existingCredentials.map((row) => row.username));

    const allUsers = await users.find({}).toArray();
    let createdCount = 0;
    let skippedCount = 0;

    for (const user of allUsers) {
        if (!user.firstName && !user.lastName && user.name) {
            await users.updateOne({ _id: user._id }, { $set: splitFullName(user.name) });
        }

        if (migratedUserIds.has(String(user._id))) {
            skippedCount += 1;
            continue;
        }

        const credentials = { userId: user._id };
        for (const field of CREDENTIAL_FIELDS) {
            if (user[field] !== undefined && user[field] !== null) credentials[field] = user[field];
        }
        credentials.username = pickFreeUsername(makeBaseUsername(user), takenUsernames);

        await UserCredentials.create(credentials);
        createdCount += 1;
        console.log(`${user.email} -> username "${credentials.username}"`);
    }

    const unsetMovedFields = Object.fromEntries(MOVED_FIELDS.map((field) => [field, ""]));
    const cleaned = await users.updateMany({}, { $unset: unsetMovedFields });

    console.log(`Done. Created ${createdCount}, skipped ${skippedCount} (already migrated).`);
    console.log(`Removed old login fields from ${cleaned.modifiedCount} user(s).`);
    await mongoose.disconnect();
}

migrateUserCredentials().catch(async (error) => {
    console.error("Migration failed:", error.message);
    await mongoose.disconnect();
    process.exit(1);
});
