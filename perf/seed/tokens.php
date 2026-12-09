<?php

/**
 * Signs in the seeded test accounts and writes their tokens for k6. Runs in the customer-service
 * image, because customer tokens are Passport tokens. Employee tokens are signed with the test key
 * made by keygen. Both work only inside the perf stack and expire after 3 hours.
 */

require __DIR__ . '/common.php';

$pdo = perfDatabase();

require '/var/www/vendor/autoload.php';
$app = require '/var/www/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

const TOKEN_SECONDS = 3 * 3600;
/** Enough for the 300 user stress run without two users sharing an account. */
const MAX_CUSTOMERS = 300;

$base64Url = fn (string $value): string => rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
$privateKey = file_get_contents('/perf-keys/auth-module-private.key');

$employeeToken = function (array $employee, string $role) use ($base64Url, $privateKey): string {
    $content = $base64Url(json_encode(['alg' => 'RS256', 'typ' => 'JWT'])) . '.' . $base64Url(json_encode([
        'sub' => (string) $employee['emp_id'],
        'jti' => bin2hex(random_bytes(16)),
        'email' => $employee['email'],
        'first_name' => $employee['first_name'],
        'last_name' => $employee['last_name'],
        'role' => $role,
        'department' => $employee['department'],
        'branch' => $employee['branch'],
        'iat' => time(),
        'exp' => time() + TOKEN_SECONDS,
    ]));
    openssl_sign($content, $signature, $privateKey, OPENSSL_ALGO_SHA256);

    return $content . '.' . $base64Url($signature);
};

$tokens = ['customers' => [], 'customer_service' => [], 'engineers' => [], 'managers' => [], 'admins' => []];

$employees = $pdo->query('SELECT * FROM employees WHERE emp_id >= ' . FIRST_EMPLOYEE . ' ORDER BY emp_id', PDO::FETCH_ASSOC);
foreach ($employees as $employee) {
    // The role names the central auth module puts in real tokens.
    [$group, $role] = match (true) {
        $employee['role'] === 'admin' => ['admins', 'Branch Admin'],
        $employee['role'] === 'customer service' => ['customer_service', 'Employee'],
        $employee['position_level'] === 'Manager' => ['managers', 'Manager'],
        default => ['engineers', 'Engineer'],
    };
    $tokens[$group][] = ['id' => (int) $employee['emp_id'], 'email' => $employee['email'], 'token' => $employeeToken($employee, $role)];
}

$machineOf = $pdo->query("SELECT client_ID, MIN(machine_ID) FROM machines WHERE asset_type = 'equipment' GROUP BY client_ID")
    ->fetchAll(PDO::FETCH_KEY_PAIR);
foreach (App\Models\Client::where('id', '>=', FIRST_CLIENT)->orderBy('id')->limit(MAX_CUSTOMERS)->get() as $client) {
    $tokens['customers'][] = [
        'id' => $client->id,
        'machine_id' => (int) $machineOf[$client->id],
        'token' => $client->createToken('client')->accessToken,
    ];
}

foreach ($tokens as $group => $list) {
    if ($list === []) {
        fwrite(STDERR, "No accounts for '{$group}'. Run the seed first.\n");
        exit(1);
    }
}

file_put_contents('/perf-tokens/tokens.json', json_encode($tokens));
echo 'Tokens ready: ' . implode(', ', array_map(fn ($list, $group) => count($list) . " {$group}", $tokens, array_keys($tokens))) . ".\n";
