import React from 'react';
import DepartmentManagerTickets from '@/components/manager/DepartmentManagerTickets';

export default function ITManagerTickets() {
  return (
    <DepartmentManagerTickets
      defaultDepartment="IT"
      routeBase="/it-manager"
      title="IT Ticket Queue & Assignment"
      subtitle="Manage assignments, triage incoming service requests, and track technician workload."
      searchPlaceholder="Search by ticket ID, subject, assignee, category..."
      subjectColumnLabel="Subject & Category"
      emptyTitle="No IT tickets found"
      emptyDescription="The IT ticket queue is currently all caught up."
    />
  );
}
