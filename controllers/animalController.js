const mongoose = require("mongoose");
const { getShelterName } = require("../utils/globalSettings");
const Animal = require("../models/Animal");
const User = require("../models/User");
const { findUserIdsByRole } = require("../utils/userAccounts");
const Notification = require("../models/Notifications");
const AdoptionApplication = require("../models/AdoptionApplication");
const FosterAssignment = require("../models/FosterAssignment");
const {
    sendPetAvailableEmail,
} = require("../services/emailService");
//new route for personality service to get the personality traits of the animal
const { withPersonality } = require("../services/personalityService");
const { listShelterIntakeAsFoundReport, removeShelterListing } = require("./lostFoundController");
const LostFoundReport = require("../models/LostFoundReport");
const { closeApplicationsForUnavailablePet } = require("../services/applicantNotifier");

async function notifyAdoptersAboutAnimal(animal) {
    const adopters = await User.find({
        _id: { $in: await findUserIdsByRole("adopter") },
    }).select("_id email");

    if (!adopters.length) {
        return;
    }

    await Notification.insertMany(
        adopters.map((adopter) => ({
            user: adopter._id,
            title: "New pet available",
            message:
                `${animal.name} is now available for adoption at RescueBase.`,
            type: "adoption_update",
        }))
    );

    await Promise.allSettled(
        adopters
            .filter((adopter) => adopter.email)
            .map((adopter) =>
                sendPetAvailableEmail(
                    adopter.email,
                    animal.name,
                    animal.type
                )
            )
    );
}

exports.createAnimal = async (req, res) => {
    const name = String(req.body.name || "").trim();
    const type = String(req.body.type || "").trim();

    if (!name) {
        const error = new Error("Animal name is required.");
        error.statusCode = 400;
        throw error;
    }

    if (!type) {
        const error = new Error("Animal type is required.");
        error.statusCode = 400;
        throw error;
    }

    const age = Number(req.body.age || 0);
    const MAX_ANIMAL_AGE_YEARS = 100;

    if (Number.isNaN(age) || age < 0 || age > MAX_ANIMAL_AGE_YEARS) {
        const error = new Error(`Animal age must be between 0 and ${MAX_ANIMAL_AGE_YEARS} years.`);
        error.statusCode = 400;
        throw error;
    }

    const adminId = req.user?.id;
    const adminEmail = String(
        req.user?.email || ""
    ).trim().toLowerCase();

    if (!adminId || !adminEmail) {
        const error = new Error("Auth admin info is missing.");
        error.statusCode = 401;
        throw error;
    }

    const adminUser = await User.findById(adminId).select(
        "name email"
    );

    if (!adminUser) {
        const error = new Error(
            "Auth admin account was not found."
        );
        error.statusCode = 401;
        throw error;
    }
        // Admin and staff entries are approved right awayalso the volunteer entries wait for reviewz
    const creatorRole = String(req.user.role || "").toLowerCase();
    const autoApprove = ["admin", "staff"].includes(creatorRole);

    const adminName = String(
        adminUser.name ||
        adminUser.username ||
        "Admin User"
    ).trim();

    const animal = await Animal.create({
        name,
        type,
        breed: String(req.body.breed || "").trim(),
        age,
        gender: String(
            req.body.gender || "Unknown"
        ).trim(),
        size: String(
            req.body.size || "Unknown"
        ).trim(),
        color: String(req.body.color || "").trim(),
        image: String(req.body.image || "").trim(),
        description: String(
            req.body.description || ""
        ).trim(),
        medicalStatus: String(
            req.body.medicalStatus || ""
        ).trim(),
        spayNeuterStatus: String(req.body.spayNeuterStatus || "Unknown").trim(),
        behaviorNotes: String(
            req.body.behaviorNotes || ""
        ).trim(),
        energyLevel: req.body.energyLevel ?? null,
        friendliness: req.body.friendliness ?? null,
        humanSociability: req.body.humanSociability ?? null,
        animalSociability: req.body.animalSociability ?? null,
        trainability: req.body.trainability ?? null,
        anxietyLevel: req.body.anxietyLevel ?? null,
        aggressionLevel: req.body.aggressionLevel ?? null,
        activityLevel: req.body.activityLevel ?? null,
        intakeDate: req.body.intakeDate || Date.now(),
        intakeCondition: String(
            req.body.intakeCondition || "Unknown"
        ).trim(),
        intakeType: String(
            req.body.intakeType || "Rescued"
        ).trim(),
        sourceLocation: String(req.body.sourceLocation || "").trim(),//forda source location of the animal if available
        intakeNotes: String(req.body.intakeNotes || "").trim(),
        rescuedBy: String(
            req.body.rescuedBy || ""
        ).trim(),
        intakeStatus: autoApprove ? "approved" : "pending_review",
        availabilityStatus: autoApprove
            ? String(req.body.availabilityStatus || "unavailable").trim()
            : "unavailable",
        adoptionStatus: autoApprove
            ? String(req.body.adoptionStatus || "available").trim()
            : "available",
        fosterStatus: String(req.body.fosterStatus || "none").trim(),
        location: String(
            req.body.location || (await getShelterName())
        ).trim(),
        latitude: req.body.latitude ?? null,
        longitude: req.body.longitude ?? null,
        intakeSource: ["field", "desk"].includes(req.body.intakeSource) ? req.body.intakeSource : "",
        listOnLostFound: req.body.listOnLostFound === true,
        rejectionReason: "",
        createdByName: adminName,
        createdByEmail: adminEmail,
    });

        if (autoApprove && animal.availabilityStatus === "available") {
        await notifyAdoptersAboutAnimal(animal);
    }
        if (autoApprove) {
            await listShelterIntakeAsFoundReport(animal, req.user);
        }

    return res.status(201).json({
        success: true,
        message: autoApprove
            ? "Animal profile created."
            : "Animal intake record created and submitted for review.",// forda message to show that the animal intake record has been created and submitted for review
        animal: withPersonality(animal),
    });
};

exports.getAllAnimals = async (req, res) => {
    const filter = {};

    if (req.query.type) {
        filter.type = String(req.query.type).trim();
    }

    if (req.query.availabilityStatus) {
        filter.availabilityStatus = String(
            req.query.availabilityStatus
        ).trim();
    }

    if (req.query.adoptionStatus) {
        filter.adoptionStatus = String(
            req.query.adoptionStatus
        ).trim();
    }

    if (req.query.fosterStatus) {
        filter.fosterStatus = String(
            req.query.fosterStatus
        ).trim();
    }

    if (req.query.intakeStatus) {
        filter.intakeStatus = String(
            req.query.intakeStatus
        ).trim();
    } else {
        filter.$or = [
            {
                intakeStatus: "approved",
            },
            {
                intakeStatus: {
                    $exists: false,
                },
            },
        ];
    }

    const animals = await Animal.find(filter).sort({
        createdAt: -1,
    });

    return res.status(200).json({
        success: true,
        animals: animals.map(withPersonality),
    });
};

// Staff and admin: the review queue. Volunteers: only the intakes they logged, in every status,
// so they can follow what happened to each one
exports.getPendingIntakes = async (req, res) => {
    const filter = req.user?.role === "volunteer"
        ? {
            createdByEmail: String(req.user.email || "").trim().toLowerCase(),
            intakeStatus: { $in: ["pending_review", "approved", "rejected"] },
        }
        : { intakeStatus: "pending_review" };

    const intakes = await Animal.find(filter).sort({
        createdAt: -1,
    });

    return res.status(200).json({
        success: true,
        intakes: intakes.map(withPersonality),
    });
};

exports.getAnimalById = async (req, res) => {
    const animalId = String(
        req.params.id || ""
    ).trim();

    if (!mongoose.isValidObjectId(animalId)) {
        const error = new Error("Invalid animal ID.");
        error.statusCode = 400;
        throw error;
    }

    const animal = await Animal.findById(animalId);

    if (!animal) {
        const error = new Error(
            "Animal profile not found."
        );
        error.statusCode = 404;
        throw error;
    }

    return res.status(200).json({
        success: true,
        animal: withPersonality(animal),
    });
};

exports.approveIntake = async (req, res) => {
    const animalId = String(
        req.params.id || ""
    ).trim();

    if (!mongoose.isValidObjectId(animalId)) {
        const error = new Error("Invalid animal ID.");
        error.statusCode = 400;
        throw error;
    }

    const animal = await Animal.findById(animalId);

    if (!animal) {
        const error = new Error(
            "Animal profile not found."
        );
        error.statusCode = 404;
        throw error;
    }

    if (animal.intakeStatus === "approved") {
        const error = new Error(
            "This intake is already approved."
        );
        error.statusCode = 400;
        throw error;
    }

    if (animal.intakeStatus !== "pending_review") {
        const error = new Error(
            "This intake is not awaiting review."
        );
        error.statusCode = 400;
        throw error;
    }

    animal.intakeStatus = "approved";
    animal.availabilityStatus = "unavailable"; // staff list it for adoption after checks
    animal.adoptionStatus = "available";
    animal.rejectionReason = "";

    await animal.save();

    await listShelterIntakeAsFoundReport(animal, req.user);

    return res.status(200).json({
        success: true,
        message:
            "Animal intake approved successfully.",
        animal: withPersonality(animal),
    });
};

exports.rejectIntake = async (req, res) => {
    const animalId = String(
        req.params.id || ""
    ).trim();

    if (!mongoose.isValidObjectId(animalId)) {
        const error = new Error("Invalid animal ID.");
        error.statusCode = 400;
        throw error;
    }

    const reason = String(
        req.body.reason ||
        req.body.rejectionReason ||
        ""
    ).trim();

    if (!reason) {
        const error = new Error(
            "A rejection reason is required."
        );
        error.statusCode = 400;
        throw error;
    }

    const animal = await Animal.findById(animalId);

    if (!animal) {
        const error = new Error(
            "Animal profile not found."
        );
        error.statusCode = 404;
        throw error;
    }

    animal.intakeStatus = "rejected";
    animal.availabilityStatus = "unavailable";
    animal.rejectionReason = reason;

    await animal.save();

    return res.status(200).json({
        success: true,
        message: "Animal intake rejected.",
        animal: withPersonality(animal),
    });
};

exports.updateAnimal = async (req, res) => {
    const animalId = String(
        req.params.id || ""
    ).trim();

    if (!mongoose.isValidObjectId(animalId)) {
        const error = new Error("Invalid animal ID.");
        error.statusCode = 400;
        throw error;
    }

    const existingAnimal = await Animal.findById(animalId);

    if (!existingAnimal) {
        const error = new Error(
            "Animal profile not found."
        );
        error.statusCode = 404;
        throw error;
    }

    const wasAvailable =
        existingAnimal.intakeStatus === "approved" &&
        existingAnimal.availabilityStatus === "available" &&
        existingAnimal.adoptionStatus === "available";

    const allowedFields = [
        "name",
        "type",
        "breed",
        "age",
        "gender",
        "size",
        "color",
        "image",
        "description",
        "medicalStatus",
        "spayNeuterStatus",
        "behaviorNotes",
        "behaviorAssessedBy",
        "behaviorAssessedAt",
        "energyLevel",
        "friendliness",
        "humanSociability",
        "animalSociability",
        "trainability",
        "anxietyLevel",
        "aggressionLevel",
        "activityLevel",
        "intakeDate",
        "intakeCondition",
        "intakeType",
        "sourceLocation",//new
        "intakeNotes",
        "rescuedBy",
        "availabilityStatus",
        "adoptionStatus",
        "fosterStatus",
        "location",
        "latitude",
        "longitude",
    ];

    const allowedUpdates = {};

    for (const field of allowedFields) {
        if (req.body[field] !== undefined) {
            allowedUpdates[field] = req.body[field];
        }
    }

    if (allowedUpdates.age !== undefined) {
        const age = Number(allowedUpdates.age);

        if (Number.isNaN(age) || age < 0 || age > 100) {
            const error = new Error(
                "Animal age must be between 0 and 100 years."
            );
            error.statusCode = 400;
            throw error;
        }

        allowedUpdates.age = age;
    }

    if (allowedUpdates.name !== undefined) {
        allowedUpdates.name = String(
            allowedUpdates.name
        ).trim();
    }

    if (allowedUpdates.type !== undefined) {
        allowedUpdates.type = String(
            allowedUpdates.type
        ).trim();
    }

    if (allowedUpdates.intakeType !== undefined) {
        allowedUpdates.intakeType = String(
            allowedUpdates.intakeType
        ).trim();
    }

    if (allowedUpdates.rescuedBy !== undefined) {
        allowedUpdates.rescuedBy = String(
            allowedUpdates.rescuedBy
        ).trim();
    }

    if (Object.keys(allowedUpdates).length === 0) {
        const error = new Error(
            "No valid fields provided for this update."
        );
        error.statusCode = 400;
        throw error;
    }

    const animal = await Animal.findByIdAndUpdate(
        animalId,
        {
            $set: allowedUpdates,
        },
        {
            returnDocument: "after",
            runValidators: true,
        }
    );

    if (!animal) {
        const error = new Error(
            "Animal profile not found."
        );
        error.statusCode = 404;
        throw error;
    }

    const isAvailable =
        animal.intakeStatus === "approved" &&
        animal.availabilityStatus === "available" &&
        animal.adoptionStatus === "available";

    if (!wasAvailable && isAvailable) {
        await notifyAdoptersAboutAnimal(animal);
    }

    // Any open application is rejected automatically when the pet stops being available
    if (wasAvailable && !isAvailable) {
        await closeApplicationsForUnavailablePet(animal._id, animal.name, "");
    }

    return res.status(200).json({
        success: true,
        message:
            "Animal profile updated successfully.",
        animal: withPersonality(animal),
    });
};

exports.deleteAnimal = async (req, res) => {
    const animalId = String(
        req.params.id || ""
    ).trim();

    if (!mongoose.isValidObjectId(animalId)) {
        const error = new Error("Invalid animal ID.");
        error.statusCode = 400;
        throw error;
    }

    const existing = await Animal.findById(animalId).select("name");

    if (!existing) {
        const error = new Error(
            "Animal profile not found."
        );
        error.statusCode = 404;
        throw error;
    }

    // Deleting would leave these records stuck, so finish them first
    const activeApplications = await AdoptionApplication.countDocuments({
        animalId,
        status: { $in: ["pending", "interview_scheduled", "interview_completed"] },
    });

    if (activeApplications > 0) {
        const error = new Error(
            `${existing.name} has ${activeApplications} open adoption application(s). Reject or finish them before deleting.`
        );
        error.statusCode = 409;
        throw error;
    }

    const activeFoster = await FosterAssignment.exists({
        status: "active",
        $or: [{ animalId }, { animalId: null, petName: existing.name }],
    });

    if (activeFoster) {
        const error = new Error(
            `${existing.name} is in an active foster assignment. Complete or delete the assignment first.`
        );
        error.statusCode = 409;
        throw error;
    }

    const pendingLostFoundClaim = await LostFoundReport.exists({
        linkedAnimal: animalId,
        claimStatus: "pending",
    });

    if (pendingLostFoundClaim) {
        const error = new Error(
            `${existing.name} has a pending Lost & Found ownership claim. Approve or reject it before deleting.`
        );
        error.statusCode = 409;
        throw error;
    }

    await removeShelterListing(animalId);

    const animal = await Animal.findByIdAndDelete(
        animalId
    );

    return res.status(200).json({
        success: true,
        message:
            "Animal profile deleted successfully.",
    });
};