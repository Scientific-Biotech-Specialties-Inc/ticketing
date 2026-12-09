<?php

/**
 * Fills the perf MongoDB database with chat messages. Runs in the messaging-service image, after
 * seed.php, because messages follow the seeded tickets.
 */

require __DIR__ . '/common.php';

$pdo = perfDatabase();
seedSize();
$database = (string) getenv('MONGODB_DATABASE');
if ($database !== PERF_MONGO_DATABASE) {
    refuse("MONGODB_DATABASE is '{$database}', expected '" . PERF_MONGO_DATABASE . "'.");
}

$mongo = new MongoDB\Driver\Manager((string) getenv('MONGODB_URI'));
$namespace = PERF_MONGO_DATABASE . '.messages';

$clear = new MongoDB\Driver\BulkWrite();
$clear->delete([]);
$mongo->executeBulkWrite($namespace, $clear);

$total = 0;
$batch = new MongoDB\Driver\BulkWrite(['ordered' => false]);
$tickets = $pdo->query('SELECT ticket_ID, created_by, UNIX_TIMESTAMP(created_at) AS created FROM tickets ORDER BY ticket_ID');
foreach ($tickets as $ticket) {
    for ($n = 0; $n < MESSAGES_PER_TICKET; $n++) {
        $fromCustomer = $n % 2 === 1;
        $sentAt = new MongoDB\BSON\UTCDateTime(((int) $ticket['created'] + $n * 300) * 1000);
        $batch->insert([
            'ticket_id' => (int) $ticket['ticket_ID'],
            'sender_id' => $fromCustomer ? (int) $ticket['created_by'] : null,
            'sender_name' => $fromCustomer ? 'Perf Customer' : 'Customer Support Assistant',
            'sender_type' => $fromCustomer ? 'customer' : 'cs',
            'message' => 'Perf message ' . ($n + 1),
            'attachments' => [],
            'is_internal' => false,
            'created_at' => $sentAt,
            'updated_at' => $sentAt,
        ]);
        $total++;
    }
    if (count($batch) >= 5000) {
        $mongo->executeBulkWrite($namespace, $batch);
        $batch = new MongoDB\Driver\BulkWrite(['ordered' => false]);
    }
}
if (count($batch) > 0) {
    $mongo->executeBulkWrite($namespace, $batch);
}

echo "Seeded {$total} chat messages.\n";
