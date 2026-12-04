const { SUPPORT_EMAIL } = require("../utils/userAccounts");

// Plain words for a value that must be unique (MongoDB error 11000), by field name
const DUPLICATE_MESSAGES = {
    email: "An account with this email already exists. Log in instead.",
    username: "That username is already taken. Try another one.",
    firebaseUid: `This Google account is already linked to another RescueBase account. Contact ${SUPPORT_EMAIL}.`,
    userId: `This account already has login details. Contact ${SUPPORT_EMAIL}.`,
};
const DUPLICATE_FALLBACK = "This already exists. Check the details and try again.";
const CRASH_MESSAGE = `Something went wrong on our side. Try again, and if it keeps happening contact ${SUPPORT_EMAIL}.`;

module.exports = function errorHandler(error, req, res, next) {
    // A malformed ID in the URL (e.g. /api/users/abc) is the caller's mistake, not a server crash
    if (error.name === "CastError" && error.kind === "ObjectId") {
        return res.status(400).json({
            success: false,
            message: "Invalid ID.",
        });
    }

    console.error("===SERVER ERROR===");
    console.error(error);
    console.error("==================");

    // Two records with the same unique value: say which one, never the raw "E11000 duplicate key" text
    if (error.code === 11000) {
        const field = Object.keys(error.keyPattern || error.keyValue || {})[0];
        return res.status(409).json({
            success: false,
            message: DUPLICATE_MESSAGES[field] || DUPLICATE_FALLBACK,
        });
    }

    // Mongoose validation: the first field's own message, not "User validation failed: ..."
    if (error.name === "ValidationError") {
        const firstProblem = Object.values(error.errors || {})[0];
        return res.status(400).json({
            success: false,
            message: firstProblem?.message || "Some details are missing or invalid.",
        });
    }

    // Messages we wrote ourselves (plain Error) are shown; code bugs, database and
    // network failures (TypeError, MongoServerError...) stay in the server log
    const isOwnMessage = error.statusCode || error.name === "Error";

    return res.status(error.statusCode || 500).json({
        success: false,
        message: isOwnMessage && error.message ? error.message : CRASH_MESSAGE,
    });
};
