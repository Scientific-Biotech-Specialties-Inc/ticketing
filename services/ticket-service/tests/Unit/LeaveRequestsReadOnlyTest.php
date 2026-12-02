<?php

namespace Tests\Unit;

use PHPUnit\Framework\TestCase;

/**
 * employee-service owns employee_leave_requests. ticket-service reads it to leave people on leave
 * out of the escalation chain, and must never write it. This guard is the enforcement: the shared
 * database grants do not stop a write.
 */
class LeaveRequestsReadOnlyTest extends TestCase
{
    private const TABLE = 'employee_leave_requests';

    private const WRITE_METHODS = '(?:insert\w*|update\w*|upsert|delete|truncate|increment\w*|decrement\w*|forceDelete)';

    public function test_ticket_service_never_writes_employee_leave_requests(): void
    {
        $violations = [];
        $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator(dirname(__DIR__, 2) . '/app', \FilesystemIterator::SKIP_DOTS));
        foreach ($files as $file) {
            if ($file->getExtension() !== 'php') {
                continue;
            }
            foreach ($this->scan((string) file_get_contents($file->getPathname())) as $reason) {
                $violations[] = $file->getPathname() . ': ' . $reason;
            }
        }

        $this->assertSame([], $violations, "ticket-service writes employee_leave_requests:\n" . implode("\n", $violations));
    }

    public function test_the_scanner_catches_writes_and_allows_reads(): void
    {
        $this->assertNotEmpty($this->scan("<?php DB::table('employee_leave_requests')->where('id', 1)->update(['status' => 'x']);"));
        $this->assertNotEmpty($this->scan('<?php DB::table("employee_leave_requests as l")->insert([]);'));
        $this->assertNotEmpty($this->scan("<?php DB::statement('DELETE FROM employee_leave_requests');"));
        $this->assertNotEmpty($this->scan("<?php class LeaveRequest extends Model { protected \$table = 'employee_leave_requests'; }"));

        $this->assertSame([], $this->scan("<?php DB::table('employee_leave_requests')->where('status', 'approved')->pluck('emp_id');"));
        $this->assertSame([], $this->scan("<?php \$q->whereNotExists(fn (\$s) => \$s->from('employee_leave_requests as e')); DB::table('tickets')->update([]);"));
        $this->assertSame([], $this->scan("<?php // DB::table('employee_leave_requests')->delete();"));
    }

    /** @return string[] */
    private function scan(string $source): array
    {
        $code = $this->stripComments($source);
        $found = [];

        // Query builder: DB::table('employee_leave_requests')...->update(...) in the same statement.
        if (preg_match_all('/DB::table\(\s*([\'"])employee_leave_requests(?:\s+as\s+\w+)?\1\s*\)/i', $code, $m, PREG_OFFSET_CAPTURE)) {
            foreach ($m[0] as [, $offset]) {
                if (preg_match('/->\s*' . self::WRITE_METHODS . '\s*\(/', $this->statementFrom($code, $offset))) {
                    $found[] = 'query builder write';
                }
            }
        }

        // Raw statements naming the table.
        if (preg_match_all('/DB::(statement|unprepared|insert|update|delete)\s*\(/', $code, $m, PREG_OFFSET_CAPTURE)) {
            foreach ($m[0] as [, $offset]) {
                if (preg_match('/(?<!\w)`?' . self::TABLE . '`?(?!\w)/i', $this->statementFrom($code, $offset))) {
                    $found[] = 'raw statement write';
                }
            }
        }

        // An Eloquent model on the table can save or delete.
        if (preg_match('/class\s+\w+\s+extends\s+\S*Model\b/', $code)
            && preg_match('/\$table\s*=\s*[\'"]' . self::TABLE . '[\'"]/', $code)) {
            $found[] = 'writable model';
        }

        return $found;
    }

    private function statementFrom(string $code, int $offset): string
    {
        $end = strpos($code, ';', $offset);

        return substr($code, $offset, $end === false ? null : $end - $offset);
    }

    private function stripComments(string $source): string
    {
        $out = '';
        foreach (token_get_all($source) as $token) {
            if (is_array($token) && in_array($token[0], [T_COMMENT, T_DOC_COMMENT], true)) {
                continue;
            }
            $out .= is_array($token) ? $token[1] : $token;
        }

        return $out;
    }
}
