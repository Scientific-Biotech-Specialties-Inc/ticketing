import React from 'react';
import DepartmentManagerTickets from '@/components/manager/DepartmentManagerTickets';

export default function ServiceManagerTickets() {
  return (
    <DepartmentManagerTickets
      defaultDepartment="Service"
      routeBase="/service-manager"
      title="Service Ticket Queue & Assignment"
      subtitle="Manage assignments, triage incoming equipment service requests, and track technician workload."
      searchPlaceholder="Search by ticket ID, subject, assignee, equipment..."
      subjectColumnLabel="Subject & Equipment"
      emptyTitle="No Service tickets found"
      emptyDescription="The Service ticket queue is currently all caught up."
      hideRowEscalate
    />
  );
}
