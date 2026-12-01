const mongoose = require("mongoose");

// How a user logs in and what they are allowed to do.
// Who the person is (name, email, photo) stays in User.
const userCredentialsSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            unique: true,
        },

        username: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            lowercase: true,
            minlength: 3,
            maxlength: 30,
            match: [/^[a-z0-9._]+$/, "Username can only use letters, numbers, dots and underscores."],
        },

        password: {
            type: String,
            default: "",
            select: false,
        },

        role: {
            type: String,
            enum: ["adopter", "foster", "volunteer", "staff", "admin"],
            default: "adopter",
        },

        provider: {
            type: String,
            enum: ["google", "local"],
            default: "google",
        },

        firebaseUid: {
            type: String,
            unique: true,
            sparse: true,
        },

        emailOtp: { type: String, default: "", select: false },
        emailOtpExpires: { type: Date, default: null, select: false },
        emailOtpAttempts: { type: Number, default: 0, select: false },
        emailOtpLockedUntil: { type: Date, default: null, select: false },

        loginOtp: { type: String, default: "", select: false },
        loginOtpExpires: { type: Date, default: null, select: false },
        loginOtpAttempts: { type: Number, default: 0, select: false },
        loginOtpLockedUntil: { type: Date, default: null, select: false },

        passwordResetToken: { type: String, default: "", select: false },
        passwordResetExpires: { type: Date, default: null, select: false },
        passwordResetAttempts: { type: Number, default: 0, select: false },
        passwordResetLockedUntil: { type: Date, default: null, select: false },

        passwordLoginAttempts: { type: Number, default: 0, select: false },
        passwordLoginLockedUntil: { type: Date, default: null, select: false },

        trustedDevices: [
            {
                tokenHash: { type: String, required: true },
                deviceName: { type: String, default: "Unknown Device" },
                createdAt: { type: Date, default: Date.now },
                lastUsedAt: { type: Date, default: Date.now },
                expiresAt: { type: Date, required: true },
            },
        ],
    },
    { timestamps: true }
);

module.exports = mongoose.model("UserCredentials", userCredentialsSchema);
