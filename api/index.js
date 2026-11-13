console.log("[BOOT] api/index.js started");

let app;

try {
    console.log("[BOOT] Loading Express application");

    app = require("../index");

    console.log("[BOOT] Express application loaded");
} catch (error) {
    console.error("[BOOT] APPLICATION LOAD FAILED");
    console.error(error);
    throw error;
}

module.exports = app;
