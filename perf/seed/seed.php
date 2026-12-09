<?php

/**
 * Fills the perf MySQL database with made up data. Runs in the ticket-service image.
 *
 * Safe to run again: it clears what it (and earlier test runs) created and starts over. The random
 * seed is fixed, so ids and contents are the same every time. Dates count back from today.
 */

require __DIR__ . '/common.php';
require '/var/www/vendor/autoload.php';

$pdo = perfDatabase();
$size = seedSize();
mt_srand(60);

$now = time();
$date = fn (int $time): string => gmdate('Y-m-d H:i:s', $time);
$today = $date($now);

// ─── Clear earlier data ──────────────────────────────────────────────────────────────────────────
$pdo->exec('SET FOREIGN_KEY_CHECKS=0');
foreach ([
    'tickets', 'ticket_assignments', 'ticket_assignment_periods', 'ticket_audit_logs', 'ticket_attachments',
    'ticket_drafts', 'ticket_escalation_timers', 'ticket_reimbursements', 'ticket_remarks', 'ticket_sla_alerts',
    'ticket_triage_locks', 'internal_notes', 'hold_requests', 'proof_of_completion', 'reassignment_requests',
    'leave_ticket_handovers', 'customer_feedback', 'notifications', 'machines', 'customer_organizations',
    'ai_conversations', 'kb_articles', 'kb_chunks', 'kb_embeddings', 'email_configurations', 'failed_jobs',
    'oauth_access_tokens',
] as $table) {
    $pdo->exec("TRUNCATE TABLE `{$table}`");
}
$pdo->exec('DELETE FROM clients WHERE id >= ' . FIRST_CLIENT);
$pdo->exec('DELETE FROM employees WHERE emp_id >= ' . FIRST_EMPLOYEE);
$pdo->exec('UPDATE clients SET organization_id = NULL');
$pdo->exec('SET FOREIGN_KEY_CHECKS=1');

// Cached lists would still show the old rows.
$redis = new Redis();
$redis->connect((string) getenv('REDIS_HOST'), (int) getenv('REDIS_PORT'));
$redis->flushAll();

$pdo->beginTransaction();

$ids = fn (string $sql): array => $pdo->query($sql)->fetchAll(PDO::FETCH_KEY_PAIR);
$branchRows = $pdo->query('SELECT slug, id, name FROM branches')->fetchAll(PDO::FETCH_UNIQUE | PDO::FETCH_ASSOC);
$status = $ids('SELECT status_name, ticket_status_ID FROM ticket_statuses');
$type = $ids('SELECT type_name, ticket_type_ID FROM ticket_types');
$category = $ids('SELECT category_name, problem_category_ID FROM problem_categories');
$machineCategory = (int) $pdo->query('SELECT MIN(category_ID) FROM machine_categories')->fetchColumn();

// ─── Hospitals, customers and equipment ──────────────────────────────────────────────────────────
$organizations = new BulkInsert($pdo, 'customer_organizations');
for ($i = 1; $i <= $size['hospitals']; $i++) {
    $organizations->add(['id' => $i, 'name' => "Perf Hospital {$i}", 'normalized_name' => "perf hospital {$i}", 'created_at' => $today, 'updated_at' => $today]);
}
$organizations->flush();

$branchOfCustomer = fn (int $index): string => BRANCH_SLUGS[($index % $size['hospitals']) % count(BRANCH_SLUGS)];

$clients = new BulkInsert($pdo, 'clients');
$machines = new BulkInsert($pdo, 'machines');
for ($i = 0; $i < $size['customers']; $i++) {
    $id = FIRST_CLIENT + $i;
    $hospital = $i % $size['hospitals'] + 1;
    $clients->add([
        'id' => $id, 'client_name' => "Perf Hospital {$hospital}", 'organization_id' => $hospital,
        'address' => 'Test Address', 'contact_number' => '0000000000', 'email' => "customer{$i}@perf.test",
        'status' => 1, 'created_at' => $today, 'updated_at' => $today,
    ]);
}
$clients->flush();
for ($i = 0; $i < $size['customers']; $i++) {
    foreach (['equipment' => 'Perf Analyzer', 'software' => 'Perf Lab Software'] as $assetType => $name) {
        $machines->add([
            'machine_ID' => $i * 2 + ($assetType === 'equipment' ? 1 : 2), 'category_ID' => $machineCategory,
            'client_ID' => FIRST_CLIENT + $i, 'asset_type' => $assetType, 'source' => 'manual',
            'branch_id' => $branchOfCustomer($i), 'machine_name' => "{$name} {$i}",
            'serial_number' => strtoupper("PERF-{$assetType}-{$i}"), 'status' => 'active',
            'created_at' => $today, 'updated_at' => $today,
        ]);
    }
}
$machines->flush();

// ─── Employees ───────────────────────────────────────────────────────────────────────────────────
// Roles are stored the way sign in maps them, so a test sign in never rewrites the row.
$employees = new BulkInsert($pdo, 'employees');
$engineers = array_fill_keys(BRANCH_SLUGS, []);
$customerService = array_fill_keys(BRANCH_SLUGS, []);
for ($i = 0; $i < $size['employees']; $i++) {
    $id = FIRST_EMPLOYEE + $i;
    $slug = BRANCH_SLUGS[$i % count(BRANCH_SLUGS)];
    $round = intdiv($i, count(BRANCH_SLUGS));
    [$role, $department, $level] = match (true) {
        $round === 0 => ['admin', 'Admin', null],
        $round === 1 => ['service', 'Service', 'Manager'],
        $round % 5 === 2 => ['customer service', 'Customer Service', 'Employee'],
        default => ['service', 'Service', 'Engineer'],
    };
    if ($role === 'customer service') {
        $customerService[$slug][] = $id;
    } elseif ($level === 'Engineer') {
        $engineers[$slug][] = $id;
    }
    $employees->add([
        'emp_id' => $id, 'email' => "employee{$i}@perf.test", 'first_name' => 'Perf', 'last_name' => "Employee {$i}",
        'role' => $role, 'department' => $department, 'branch' => $branchRows[$slug]['name'],
        'branch_id' => $branchRows[$slug]['id'], 'position_level' => $level, 'is_active' => 1,
        'is_ticketing_employee' => 1, 'created_at' => $today, 'updated_at' => $today,
    ]);
}
$employees->flush();

// ─── Tickets ─────────────────────────────────────────────────────────────────────────────────────
// 10% open, 5% in progress or escalated, 85% resolved or closed, over 18 months.
$tickets = new BulkInsert($pdo, 'tickets');
$assignments = new BulkInsert($pdo, 'ticket_assignments');
$audit = new BulkInsert($pdo, 'ticket_audit_logs');
$notifications = new BulkInsert($pdo, 'notifications');

for ($id = 1; $id <= $size['tickets']; $id++) {
    $statusName = match (true) {
        $id % 20 < 2 => 'Open',
        $id % 20 === 2 => $id % 100 === 2 ? 'Escalated' : 'In Progress',
        $id % 20 < 8 => 'Resolved',
        default => 'Closed',
    };
    $active = in_array($statusName, ['Open', 'In Progress', 'Escalated'], true);
    $customer = mt_rand(0, $size['customers'] - 1);
    $clientId = FIRST_CLIENT + $customer;
    $slug = $branchOfCustomer($customer);
    $isSoftware = mt_rand(0, 1) === 1;

    $created = $now - ($active ? mt_rand(3600, 14 * 86400) : mt_rand(10 * 86400, 547 * 86400));
    $responded = $created + mt_rand(300, 3000);
    $resolved = $created + mt_rand(7200, 6 * 86400);
    $engineer = $statusName === 'Open' ? null : $engineers[$slug][mt_rand(0, count($engineers[$slug]) - 1)];
    $agent = $customerService[$slug][mt_rand(0, count($customerService[$slug]) - 1)];

    $tickets->add([
        'ticket_ID' => $id, 'ticket_number' => sprintf('PERF-%06d', $id), 'machine_ID' => $customer * 2 + ($isSoftware ? 2 : 1),
        'problem_category_ID' => $category[$isSoftware ? 'Software' : 'Service'], 'created_by' => $clientId,
        'assigned_to' => $engineer, 'ticket_type_ID' => $type['External'], 'is_internal' => 0, 'origin' => 'manual',
        'priority_ID' => mt_rand(1, 4), 'ticket_status_ID' => $status[$statusName],
        // Active tickets are due later, so the SLA scheduler does not send thousands of alerts mid test.
        'response_due_at' => $date($active ? $now + 30 * 86400 : $created + 7200),
        'resolution_due_at' => $date($active ? $now + mt_rand(30, 60) * 86400 : $created + 5 * 86400),
        'sla_status' => 'On Track', 'sla_started_at' => $date($created),
        'first_response_at' => $engineer ? $date($responded) : null,
        'title' => "Perf ticket {$id}", 'description' => str_repeat('The device stops during a test run. ', 6),
        'resolved_at' => $active ? null : $date($resolved),
        'closed_at' => $statusName === 'Closed' ? $date($resolved + 86400) : null,
        'created_at' => $date($created), 'updated_at' => $date($active ? $responded : $resolved), 'branch_id' => $slug,
    ]);

    if ($engineer) {
        $assignments->add([
            'ticket_ID' => $id, 'employee_ID' => $engineer, 'assigned_by' => $agent,
            'assignment_status' => $active ? 'accepted' : 'completed', 'assigned_at' => $date($responded),
            'accepted_at' => $date($responded), 'completed_at' => $active ? null : $date($resolved),
            'created_at' => $date($responded), 'updated_at' => $date($responded),
        ]);
    }

    for ($n = 0; $n < AUDIT_ROWS_PER_TICKET; $n++) {
        $audit->add([
            'ticket_ID' => $id, 'action_type' => $n === 0 ? 'created' : 'updated',
            'event_type' => $n === 0 ? 'ticket_created' : 'ticket_updated',
            'action_by_ID' => $n === 0 ? $clientId : $agent, 'actor_type' => $n === 0 ? 'customer' : 'employee',
            'details' => json_encode(['ticket_number' => sprintf('PERF-%06d', $id), 'step' => $n]),
            'created_at' => $date(min($now, $created + $n * 600)),
        ]);
    }

    for ($n = 0; $n < NOTIFICATIONS_PER_TICKET; $n++) {
        $notifications->add([
            'recipient_id' => $n === 0 ? $clientId : $agent, 'recipient_type' => $n === 0 ? 'customer' : 'employee',
            'title' => 'Ticket Created', 'message' => "Perf ticket {$id} was created.",
            'data' => json_encode(['type' => 'new_ticket', 'ticket_id' => $id]), 'ticket_id' => $id,
            'is_read' => $active ? 0 : 1, 'created_at' => $date($created), 'updated_at' => $date($created),
        ]);
    }

    if ($id % 500 === 0) {
        $tickets->flush();
        $assignments->flush();
    }
}
foreach ([$tickets, $assignments, $audit, $notifications] as $batch) {
    $batch->flush();
}

// ─── Knowledge base ──────────────────────────────────────────────────────────────────────────────
// All values are positive, like the stub's vectors, so questions match articles.
$articles = new BulkInsert($pdo, 'kb_articles');
$chunks = new BulkInsert($pdo, 'kb_chunks');
$embeddings = new BulkInsert($pdo, 'kb_embeddings');
for ($a = 1; $a <= $size['articles']; $a++) {
    $articles->add([
        'id' => $a, 'title' => "Perf article {$a}", 'status' => 'Published', 'content' => 'Restart the device and check the cable.',
        'published_at' => $today, 'created_at' => $today, 'updated_at' => $today,
    ]);
}
$articles->flush();
$chunkCount = $size['articles'] * CHUNKS_PER_ARTICLE;
for ($c = 1; $c <= $chunkCount; $c++) {
    $chunks->add([
        'id' => $c, 'article_id' => intdiv($c - 1, CHUNKS_PER_ARTICLE) + 1, 'chunk_index' => ($c - 1) % CHUNKS_PER_ARTICLE,
        'content' => str_repeat('Restart the device and check the cable. ', 20), 'token_count' => 160,
        'created_at' => $today, 'updated_at' => $today,
    ]);
}
$chunks->flush();
for ($c = 1; $c <= $chunkCount; $c++) {
    $vector = [];
    for ($d = 0; $d < 768; $d++) {
        $vector[] = mt_rand(0, 1000000) / 1000000;
    }
    $embeddings->add([
        'chunk_id' => $c, 'article_id' => intdiv($c - 1, CHUNKS_PER_ARTICLE) + 1, 'embedding' => json_encode($vector),
        'dimensions' => 768, 'embedding_model' => 'gemini-embedding-001', 'is_active' => 1,
        'created_at' => $today, 'updated_at' => $today,
    ]);
}
$embeddings->flush();

// ─── Email provider ──────────────────────────────────────────────────────────────────────────────
// A made up key, so ticket emails go all the way to the stub. Every service shares this APP_KEY.
$appKey = base64_decode(substr((string) getenv('APP_KEY'), strlen('base64:')));
$email = new BulkInsert($pdo, 'email_configurations');
$email->add([
    'provider' => 'Brevo', 'api_key' => (new Illuminate\Encryption\Encrypter($appKey, 'AES-256-CBC'))->encryptString('xkeysib-perf-stub'),
    'from_name' => 'Perf Test', 'from_email' => 'sender@perf.test', 'is_active' => 1, 'created_at' => $today, 'updated_at' => $today,
]);
$email->flush();

$pdo->commit();

// Fresh statistics, so MySQL picks the same query plans it would on a settled database.
$pdo->query('ANALYZE TABLE tickets, ticket_assignments, ticket_audit_logs, notifications, clients, machines, employees')->fetchAll();

printf(
    "Seeded %d tickets, %d customers, %d hospitals, %d employees, %d audit rows, %d notifications, %d embeddings.\n",
    $size['tickets'],
    $size['customers'],
    $size['hospitals'],
    $size['employees'],
    $size['tickets'] * AUDIT_ROWS_PER_TICKET,
    $size['tickets'] * NOTIFICATIONS_PER_TICKET,
    $chunkCount
);
