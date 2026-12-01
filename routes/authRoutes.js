const express = require("express");
const router = express.Router();
const asyncHandler = require("../middleware/asyncHandler");
const authController = require("../controllers/authController");
const validateRequest = require("../middleware/validateRequest");
const verifyFirebaseToken = require("../middleware/verifyFirebaseToken")

router.post("/email/signup",
    validateRequest(["firstName", "lastName", "username", "email", "password", "confirmPassword"]),
    asyncHandler(authController.emailSignup)
);

router.post("/email/verify-otp",
    validateRequest(["email", "otp"]),
    asyncHandler(authController.verifyOtp)
);

router.post("/email/verify-login-otp",
    asyncHandler(authController.verifyLoginOtp)
)

router.post("/forgot-password",
    asyncHandler(authController.forgotPassword)
);

router.post("/reset-password",
    asyncHandler(authController.resetPassword)
);

router.post("/email/resend-otp",
    validateRequest(["email"]),
    asyncHandler(authController.resendOtp)
);

router.post("/email/login",
    validateRequest(["login", "password"]),
    asyncHandler(authController.emailLogin)
);

router.post("/google/signup", verifyFirebaseToken, asyncHandler(authController.googleSignup));

router.post("/google/login", verifyFirebaseToken, asyncHandler(authController.googleLogin));

module.exports = router;