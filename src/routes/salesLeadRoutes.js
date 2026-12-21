const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const { requireAdminAccess, requireSalesOrAdminAccess } = require('../middleware/roleMiddleware');
const salesLeadController = require('../controllers/salesLeadController');

// Duplicate check & requests (Sales + Admin)
router.get('/check-duplicate', authMiddleware, requireSalesOrAdminAccess, salesLeadController.checkDuplicate);
router.post('/duplicate-requests', authMiddleware, requireSalesOrAdminAccess, salesLeadController.createDuplicateRequest);
router.get('/duplicate-requests/my', authMiddleware, requireSalesOrAdminAccess, salesLeadController.getMyDuplicateRequests);

// Admin duplicate management & merge
router.get('/duplicate-requests', authMiddleware, requireAdminAccess, salesLeadController.getAdminDuplicateRequests);
router.post('/duplicate-requests/:id/resolve', authMiddleware, requireAdminAccess, salesLeadController.resolveDuplicateRequest);
router.post('/merge', authMiddleware, requireAdminAccess, salesLeadController.mergeLeads);

// Admin duplicate-lead approvals (must be before '/:id')
router.get('/duplicate-approvals', authMiddleware, requireAdminAccess, salesLeadController.getDuplicateApprovals);
router.post('/:id/duplicate-decision', authMiddleware, requireAdminAccess, salesLeadController.decideDuplicateLead);

// Admin Sales team & performance reporting
router.get('/admin/team', authMiddleware, requireAdminAccess, salesLeadController.getSalesTeam);
router.get('/admin/performance', authMiddleware, requireAdminAccess, salesLeadController.getSalesPerformance);
router.get('/admin/performance/:employeeId', authMiddleware, requireAdminAccess, salesLeadController.getSalesEmployeeReport);

// Sales dashboard stats & personal activities
router.get('/dashboard-stats', authMiddleware, requireSalesOrAdminAccess, salesLeadController.getDashboardStats);
router.get('/activities/my', authMiddleware, requireSalesOrAdminAccess, salesLeadController.getMyActivities);

// Lead CRUD & workflow
router.get('/', authMiddleware, requireSalesOrAdminAccess, salesLeadController.getLeads);
router.post('/', authMiddleware, requireSalesOrAdminAccess, salesLeadController.createLead);
router.get('/:id', authMiddleware, requireSalesOrAdminAccess, salesLeadController.getLeadById);
router.put('/:id', authMiddleware, requireSalesOrAdminAccess, salesLeadController.updateLead);
router.patch('/:id/status', authMiddleware, requireSalesOrAdminAccess, salesLeadController.updateLeadStatus);
router.post('/:id/reopen', authMiddleware, requireAdminAccess, salesLeadController.reopenLead);
router.post('/:id/activities', authMiddleware, requireSalesOrAdminAccess, salesLeadController.addLeadActivity);

module.exports = router;
