
const mongoose = require("mongoose");
const ActivityLog = require("../models/ActivityLog");
const { attachCredentials } = require("../utils/userAccounts");

exports.getActivityLogs = async (req, res) => {
    const userId = String(req.query.userId || "").trim();
    const startDate = String(req.query.startDate || "").trim();
    const endDate = String(req.query.endDate || "").trim();

    const role = String(req.user?.role || "").toLowerCase();
    const authenticatedUserId = String(req.user?.id || "");

    const filter = {};

    // Only admins see everyone's activity; staff and volunteers see only their own.
    const canSeeAllLogs = role === "admin";

    if (!canSeeAllLogs) {
        if (!mongoose.isValidObjectId(authenticatedUserId)) {
            const error = new Error("Invalid authenticated user ID.");
            error.statusCode = 401;
            throw error;
        }

        // Ignore any userId a non-admin supplies.
        filter.user = authenticatedUserId;
    } else if (userId) {
        if (!mongoose.isValidObjectId(userId)) {
            const error = new Error("Invalid user ID.");
            error.statusCode = 400;
            throw error;
        }

        filter.user = userId;
    }

    if (startDate || endDate) {
        filter.activityDate = {};

        if (startDate) {
            const parsedStartDate = new Date(`${startDate}T00:00:00`);

            if (Number.isNaN(parsedStartDate.getTime())) {
                const error = new Error("Invalid start date.");
                error.statusCode = 400;
                throw error;
            }

            filter.activityDate.$gte = parsedStartDate;
        }

        if (endDate) {
            const parsedEndDate = new Date(`${endDate}T23:59:59.999`);

            if (Number.isNaN(parsedEndDate.getTime())) {
                const error = new Error("Invalid end date.");
                error.statusCode = 400;
                throw error;
            }

            filter.activityDate.$lte = parsedEndDate;
        }

        if (
            filter.activityDate.$gte &&
            filter.activityDate.$lte &&
            filter.activityDate.$gte > filter.activityDate.$lte
        ) {
            const error = new Error("Start date cannot be after end date.");
            error.statusCode = 400;
            throw error;
        }
    }

    // Stats use the same user scope, but not the other filters
    const scope = filter.user ? { user: filter.user } : {};

    const type = String(req.query.type || "").trim();
    if (type) filter.activityType = type;

    const search = String(req.query.search || "").trim().slice(0, 100);
    if (search) {
        filter.activity = {
            $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
            $options: "i",
        };
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekAgo = new Date(startOfToday);
    weekAgo.setDate(weekAgo.getDate() - 6);

    const [logs, matching, total, today, week, weekUsers, types] = await Promise.all([
        ActivityLog.find(filter)
            .populate("user", "name email")
            .sort({ activityDate: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        ActivityLog.countDocuments(filter),
        ActivityLog.countDocuments(scope),
        ActivityLog.countDocuments({ ...scope, activityDate: { $gte: startOfToday } }),
        ActivityLog.countDocuments({ ...scope, activityDate: { $gte: weekAgo } }),
        ActivityLog.distinct("user", { ...scope, activityDate: { $gte: weekAgo } }),
        ActivityLog.distinct("activityType", scope),
    ]);

    await attachCredentials(logs.map((log) => log.user));

    return res.status(200).json({
        success: true,
        count: logs.length,
        total: matching,
        hasMore: skip + logs.length < matching,
        stats: {
            total,
            today,
            week,
            activeUsersWeek: weekUsers.length,
        },
        types: types.filter(Boolean).sort(),
        logs,
    });
};
