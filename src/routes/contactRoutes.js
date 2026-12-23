const express = require('express');
const router = express.Router();
const contactController = require('../controllers/contactController');
const authMiddleware = require('../middleware/authMiddleware');
const { requireEditAccess } = require('../middleware/roleMiddleware');

// Public route for submission
router.post('/submit', contactController.submitContact);

// Protected routes for admin
router.get('/all', authMiddleware, contactController.getAllContacts);
router.get('/:id', authMiddleware, contactController.getContactById);
router.patch('/:id/status', authMiddleware, requireEditAccess, contactController.updateStatus);
router.patch('/:id/classification', authMiddleware, requireEditAccess, contactController.updateClassification);
router.post('/:id/send-email', authMiddleware, requireEditAccess, contactController.sendContactEmail);

module.exports = router;
