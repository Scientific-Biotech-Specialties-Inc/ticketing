<?php

use Illuminate\Support\Facades\Route;
use App\Http\Controllers\EmployeeDirectoryController;
use App\Http\Controllers\EmployeeAssignmentController;
use App\Http\Controllers\EmployeeReassignmentController;
use App\Http\Controllers\WorkLogController;
use App\Http\Controllers\DepartmentController;
use App\Http\Controllers\DepartmentRoutingController;
use App\Http\Controllers\EmployeeLeaveController;
use App\Http\Controllers\LeaveHandoverController;
use App\Http\Controllers\TicketingAccessController;

/*
|--------------------------------------------------------------------------
| Employee Service API Routes
|--------------------------------------------------------------------------
*/

Route::get('/health', function () {
    return response()->json(['status' => 'healthy', 'service' => 'employee-service']);
});

// Employee Directory & Options
Route::get('/departments', [EmployeeDirectoryController::class, 'getDepartments']);
Route::get('/assignable-employees', [EmployeeDirectoryController::class, 'assignableEmployees']);
Route::get('/employees/search', [EmployeeDirectoryController::class, 'searchEmployees']);
Route::get('/employees/filter-options', [EmployeeDirectoryController::class, 'filterOptions']);
Route::get('/tickets/{ticketId}/eligible-employees', [EmployeeDirectoryController::class, 'eligibleEmployees']);

// Authenticated Routes
Route::middleware(['auth.subsystem'])->group(function () {
    // Employee Profile & Workbenches
    Route::get('/employee/profile', [EmployeeDirectoryController::class, 'employeeProfile']);
    Route::match(['put', 'patch'], '/employee/profile', [EmployeeDirectoryController::class, 'updateProfile']);
    Route::get('/employee/leave-requests', [EmployeeLeaveController::class, 'myRequests']);
    Route::post('/employee/leave-requests', [EmployeeLeaveController::class, 'store']);
    Route::post('/employee/leave-requests/{id}/cancel', [EmployeeLeaveController::class, 'cancel'])->whereNumber('id');

    // Leave request approvals (managers, branch admins, superadmin — scoped in service)
    Route::get('/leave-requests', [EmployeeLeaveController::class, 'index']);
    Route::post('/leave-requests/{id}/respond', [EmployeeLeaveController::class, 'respond'])->whereNumber('id');
    // Ticket handover for an approved leave (handover actors only, checked in the service)
    Route::get('/leave-requests/{id}/handover', [LeaveHandoverController::class, 'show'])->whereNumber('id');
    Route::post('/leave-requests/{id}/handover', [LeaveHandoverController::class, 'store'])->whereNumber('id');
    // Requestors (spec 0045) keep My Tickets: internal tickets they raised stay unguarded.
    Route::get('/employee/tickets/internal', [EmployeeAssignmentController::class, 'internalTickets']);

    // Spec 0045 (AC-12): work queue routes are for designated ticketing employees only.
    Route::middleware(['ticketing.employee'])->group(function () {
        Route::get('/employee-tickets', [EmployeeAssignmentController::class, 'employeeTickets']);

        // Ticket Assignments & Acceptance
        Route::post('/tickets/{ticketId}/assign', [EmployeeAssignmentController::class, 'assignTicket']);
        Route::patch('/tickets/{ticketId}/accept', [EmployeeAssignmentController::class, 'acceptTicket']);
        Route::post('/tickets/{ticketId}/employee-update', [EmployeeAssignmentController::class, 'employeeUpdate']);

        // Reassignment Requests & Approvals
        Route::post('/tickets/{ticketId}/reassign-request', [EmployeeReassignmentController::class, 'reassignRequest']);
        Route::post('/tickets/{ticketId}/reassign-respond', [EmployeeReassignmentController::class, 'reassignRespond']);
        Route::get('/reassignment-requests', [EmployeeReassignmentController::class, 'reassignmentRequests']);

        // Work Logs
        Route::get('/employee/worklogs', [WorkLogController::class, 'index']);
        Route::post('/employee/worklogs', [WorkLogController::class, 'store']);
        Route::get('/employee/worklogs/export', [WorkLogController::class, 'export']);
    });

    // Spec 0045: ticketing access (superadmin, and branch admins for their own branch's people)
    Route::get('/ticketing-access/departments', [TicketingAccessController::class, 'departments']);
    Route::put('/ticketing-access/departments', [TicketingAccessController::class, 'saveDepartments']);
    Route::get('/ticketing-access/employees', [TicketingAccessController::class, 'employees']);
    Route::post('/ticketing-access/employees/bulk-designate', [TicketingAccessController::class, 'bulkDesignate']);
    Route::put('/ticketing-access/employees/{empId}', [TicketingAccessController::class, 'updateEmployee'])->whereNumber('empId');

    // Spec 0051: department routing with manager triage (roles checked in the service)
    Route::get('/assignable-departments', [DepartmentRoutingController::class, 'assignableDepartments']);
    Route::post('/tickets/{ticketId}/assign-department', [DepartmentRoutingController::class, 'assignDepartment'])->whereNumber('ticketId');
    Route::get('/department-queue', [DepartmentRoutingController::class, 'queue']);
    Route::post('/tickets/{ticketId}/department-claim', [DepartmentRoutingController::class, 'claim'])->whereNumber('ticketId');
    Route::post('/tickets/{ticketId}/department-delegate', [DepartmentRoutingController::class, 'delegate'])->whereNumber('ticketId');
    Route::post('/tickets/{ticketId}/department-return', [DepartmentRoutingController::class, 'returnToCs'])->whereNumber('ticketId');

    // Spec 0043: department codes (superadmin only, checked in the controller)
    Route::get('/departments/code-suggestion', [DepartmentController::class, 'suggestCode']);
    Route::post('/departments', [DepartmentController::class, 'store']);
    Route::put('/departments/{id}', [DepartmentController::class, 'update'])->whereNumber('id');
});
