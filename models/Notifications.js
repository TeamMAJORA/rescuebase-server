const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },

        title: {
            type: String,
            required: true,
            trim: true,
        },

        message: {
            type: String,
            required: true,
            trim: true,
        },

        type: {
            type: String,
            enum: [
                "general",
                "application_update",
                "role_application",
                "adoption_update",
                "vaccination",
                "donation",
                "foster_update",
                "pet_available",
                "interview",
                "rescue_update",
                "donation_update",
                "medical_update",
                "lost_found_update",
                "feedback_reply",
            ],
            default: "general",
        },

        // The record it is about (e.g. a foster assignment), so the bell can open it
        relatedId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null,
        },

        read: {
            type: Boolean,
            default: false,
        },

        readAt: {
            type: Date,
            default: null,
        },
    },
    {
        timestamps: true,
    }
);

module.exports = mongoose.model(
    "Notification",
    notificationSchema
);