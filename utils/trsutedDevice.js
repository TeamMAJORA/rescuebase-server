
const crypto = require("crypto");

const COOKIE_NAME = "rb_trusted_device";
// 400 days max for trusted devices
const TRUST_DURATION = 400 * 24 * 60 * 60 * 1000;
const MAX_TRUSTED_DEVICES = 10;

function hashToken(token) {
    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
}

function setTrustedDeviceCookie(res, token) {
    res.cookie(COOKIE_NAME, token, {
        httpOnly: true,
        secure: true,
        sameSite: "none",
        path: "/",
        maxAge: TRUST_DURATION,
    });
}

async function isTrustedDevice(user, token) {
    const now = new Date();

    // Remove expired device records.
    const originalLength = user.trustedDevices.length;

    user.trustedDevices = user.trustedDevices.filter(
        (device) => device.expiresAt > now
    );

    if (!token) {
        if (user.trustedDevices.length !== originalLength) {
            await user.save();
        }

        return false;
    }

    const tokenHash = hashToken(token);

    const device = user.trustedDevices.find(
        (item) => item.tokenHash === tokenHash
    );

    if (!device) {
        if (user.trustedDevices.length !== originalLength) {
            await user.save();
        }

        return false;
    }

    device.lastUsedAt = now;

    await user.save();

    return true;
}

async function registerTrustedDevice(user, req, res) {
    const now = new Date();

    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(token);

    // Remove expired records first.
    user.trustedDevices = user.trustedDevices.filter(
        (device) => device.expiresAt > now
    );

    // Keep the newest devices if the limit is reached.
    user.trustedDevices.sort(
        (a, b) => new Date(b.lastUsedAt) - new Date(a.lastUsedAt)
    );

    if (user.trustedDevices.length >= MAX_TRUSTED_DEVICES) {
        user.trustedDevices = user.trustedDevices.slice(
            0,
            MAX_TRUSTED_DEVICES - 1
        );
    }

    const userAgent = req.get("user-agent") || "Unknown Device";

    user.trustedDevices.push({
        tokenHash,
        deviceName: userAgent.substring(0, 200),
        createdAt: now,
        lastUsedAt: now,
        expiresAt: new Date(now.getTime() + TRUST_DURATION),
    });

    await user.save();

    setTrustedDeviceCookie(res, token);
}

module.exports = {
    COOKIE_NAME,
    TRUST_DURATION,
    isTrustedDevice,
    registerTrustedDevice,
};