const mongoose = require("mongoose");

// Who the person is. How they log in (username, password, role, codes)
// lives in UserCredentials.
const userSchema = new mongoose.Schema(
    {
        firstName: {
            type: String,
            default: "",
            trim: true,
        },

        lastName: {
            type: String,
            default: "",
            trim: true,
        },

        // Old full-name field. Removed once all code reads firstName/lastName.
        name: {
            type: String,
            default: "",
            trim: true,
        },

        email: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            lowercase: true,
        },

        profileImage: {
            type: String,
            default: "",
        },

        // Which update emails the user wants (in-app notifications always show).
        // Security emails (login codes, password resets) ignore these.
        emailPrefs: {
            adoption: { type: Boolean, default: true },
            petAvailable: { type: Boolean, default: true },
            foster: { type: Boolean, default: true },
            lostFound: { type: Boolean, default: true },
            donation: { type: Boolean, default: true },
            rescue: { type: Boolean, default: true },
            feedback: { type: Boolean, default: true },
        },

        status: {
            type: String,
            enum: ["active", "pending", "disabled"],
            default: "active",
        },

        roleApplication: {
            targetRole: {
                type: String,
                enum: ["adopter", "volunteer", "foster", "staff", "admin"],
                default: null,
            },

            status: {
                type: String,
                enum: ["none", "pending", "approved", "rejected"],
                default: "none",
            },

            reason: {
                type: String,
                default: "",
                trim: true,
            },

            rejectionReason: {
                type: String,
                default: "",
                trim: true,
            },

            submittedAt: {
                type: Date,
                default: null,
            },

            reviewedAt: {
                type: Date,
                default: null,
            },

            reviewedBy: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "User",
                default: null,
            },
        },

        verified: {
            type: Boolean,
            default: true,
        },
    },
    { timestamps: true }
);

module.exports = mongoose.model("User", userSchema);