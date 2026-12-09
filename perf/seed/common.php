<?php

/**
 * Shared by the perf seed scripts: the database guard, the data sizes and a bulk insert helper.
 */

const PERF_DATABASE = 'ticketing_system_perf';
const PERF_MONGO_DATABASE = 'messaging_perf';

/** First ids of seeded rows, above the ids used by the services' own reference data. */
const FIRST_CLIENT = 1001;
const FIRST_EMPLOYEE = 1001;

/** The SBSI branches used by the seed. Makati is the default branch for new tickets. */
const BRANCH_SLUGS = [
    'sbsi-makati-branch', 'sbsi-isabela-branch', 'sbsi-cebu-branch', 'sbsi-iloilo-branch', 'sbsi-davao-branch',
];

const SIZES = [
    'small' => ['tickets' => 1000, 'customers' => 100, 'hospitals' => 10, 'employees' => 50, 'articles' => 20],
    'full' => ['tickets' => 50000, 'customers' => 1000, 'hospitals' => 100, 'employees' => 200, 'articles' => 200],
];

const AUDIT_ROWS_PER_TICKET = 5;
const NOTIFICATIONS_PER_TICKET = 2;
const MESSAGES_PER_TICKET = 4;
const CHUNKS_PER_ARTICLE = 10;

function refuse(string $reason): never
{
    fwrite(STDERR, "REFUSED: {$reason} Nothing was changed.\n");
    exit(1);
}

/**
 * Opens the perf database, or stops. The seed deletes rows, so both the configured name and the
 * database the server really selected must be the perf one.
 */
function perfDatabase(): PDO
{
    $name = (string) getenv('DB_DATABASE');
    if ($name !== PERF_DATABASE) {
        refuse("DB_DATABASE is '{$name}', expected '" . PERF_DATABASE . "'.");
    }

    $pdo = new PDO(
        sprintf('mysql:host=%s;port=%s;dbname=%s;charset=utf8mb4', getenv('DB_HOST'), getenv('DB_PORT') ?: '3306', $name),
        (string) getenv('DB_USERNAME'),
        (string) getenv('DB_PASSWORD'),
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
    );

    $selected = (string) $pdo->query('SELECT DATABASE()')->fetchColumn();
    if ($selected !== PERF_DATABASE) {
        refuse("the server selected '{$selected}', expected '" . PERF_DATABASE . "'.");
    }

    return $pdo;
}

/** @return array{tickets:int, customers:int, hospitals:int, employees:int, articles:int} */
function seedSize(): array
{
    $size = getenv('PERF_SEED_SIZE') ?: 'small';

    return SIZES[$size] ?? refuse("PERF_SEED_SIZE is '{$size}', expected small or full.");
}

/** Buffers rows for one table and writes them 500 at a time. */
final class BulkInsert
{
    private array $rows = [];

    public function __construct(private readonly PDO $pdo, private readonly string $table)
    {
    }

    public function add(array $row): void
    {
        $this->rows[] = $row;
        if (count($this->rows) >= 500) {
            $this->flush();
        }
    }

    public function flush(): void
    {
        if ($this->rows === []) {
            return;
        }
        $columns = array_keys($this->rows[0]);
        $row = '(' . implode(',', array_fill(0, count($columns), '?')) . ')';
        $this->pdo->prepare(sprintf(
            'INSERT INTO `%s` (`%s`) VALUES %s',
            $this->table,
            implode('`,`', $columns),
            implode(',', array_fill(0, count($this->rows), $row))
        ))->execute(array_merge(...array_map('array_values', $this->rows)));
        $this->rows = [];
    }
}
