const express = require('express');
const router = express.Router();
const crmLeadController = require('../controllers/crmLeadController');
const authMiddleware = require('../middleware/authMiddleware');
const { requireSuperAdminOrSuperUser } = require('../middleware/roleMiddleware');

// Public route to submit an enquiry for SahajCRM product
router.post('/', crmLeadController.submitCrmLead);

// Protected routes to view leads and settings
router.get('/', authMiddleware, crmLeadController.getCrmLeads);
router.get('/settings', authMiddleware, crmLeadController.getCrmSettings);

// Protected route to update CRM product lead delivery email (Super Admin & Super User exclusive)
router.put('/settings', authMiddleware, requireSuperAdminOrSuperUser, crmLeadController.updateCrmSettings);

module.exports = router;
