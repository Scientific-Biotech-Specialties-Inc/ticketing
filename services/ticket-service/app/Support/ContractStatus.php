<?php

namespace App\Support;

use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;

/**
 * The one definition of a contract's status. Checked in this order:
 *
 *   no contract                         none
 *   cms_active is false                 expired   (the CMS stopped listing it)
 *   end_date before today               expired
 *   start_date after today              upcoming
 *   end_date within the next 30 days    expiring  (today through today + 30)
 *   otherwise                           active    (a null end_date counts as active)
 *
 * "Today" is the date in config('app.timezone'). for() is the PHP form and sql() the SQL form of
 * the same rule (used for list filters and grouped counts); keep them in step.
 */
final class ContractStatus
{
    public const NONE = 'none';
    public const EXPIRED = 'expired';
    public const UPCOMING = 'upcoming';
    public const EXPIRING = 'expiring';
    public const ACTIVE = 'active';

    public const ALL = [self::ACTIVE, self::EXPIRING, self::EXPIRED, self::UPCOMING, self::NONE];

    /** Most urgent first; used to pick a hospital's headline contract health. */
    public const URGENCY = [self::EXPIRED, self::EXPIRING, self::NONE, self::UPCOMING, self::ACTIVE];

    public const EXPIRING_WINDOW_DAYS = 30;

    public const LABELS = [
        self::ACTIVE => 'Active',
        self::EXPIRING => 'Expiring',
        self::EXPIRED => 'Expired',
        self::UPCOMING => 'Upcoming',
        self::NONE => 'No Contract',
    ];

    public static function today(): CarbonImmutable
    {
        return CarbonImmutable::now(config('app.timezone'))->startOfDay();
    }

    /**
     * @param  object|array|null  $contract  anything exposing cms_active, start_date and end_date
     */
    public static function for(object|array|null $contract, ?CarbonInterface $today = null): string
    {
        if ($contract === null) {
            return self::NONE;
        }

        $contract = (object) $contract;
        $today = CarbonImmutable::parse(($today ?? self::today())->toDateString());

        $cmsActive = $contract->cms_active ?? null;
        if ($cmsActive !== null && !(bool) $cmsActive) {
            return self::EXPIRED;
        }

        $end = self::date($contract->end_date ?? null);
        $start = self::date($contract->start_date ?? null);

        if ($end !== null && $end->lt($today)) {
            return self::EXPIRED;
        }
        if ($start !== null && $start->gt($today)) {
            return self::UPCOMING;
        }
        if ($end !== null && $end->lte($today->addDays(self::EXPIRING_WINDOW_DAYS))) {
            return self::EXPIRING;
        }

        return self::ACTIVE;
    }

    /**
     * SQL CASE of the same rule over a contracts table alias (left joined, so a null id means no
     * contract). Returns the expression and its bindings, in order.
     *
     * @return array{0:string, 1:array<int, string>}
     */
    public static function sql(string $alias = 'c', ?CarbonInterface $today = null): array
    {
        $today = CarbonImmutable::parse(($today ?? self::today())->toDateString());
        $a = $alias;

        $sql = "CASE"
            . " WHEN {$a}.id IS NULL THEN '" . self::NONE . "'"
            . " WHEN {$a}.cms_active = 0 THEN '" . self::EXPIRED . "'"
            . " WHEN {$a}.end_date < ? THEN '" . self::EXPIRED . "'"
            . " WHEN {$a}.start_date > ? THEN '" . self::UPCOMING . "'"
            . " WHEN {$a}.end_date <= ? THEN '" . self::EXPIRING . "'"
            . " ELSE '" . self::ACTIVE . "' END";

        $todayStr = $today->toDateString();

        return [$sql, [$todayStr, $todayStr, $today->addDays(self::EXPIRING_WINDOW_DAYS)->toDateString()]];
    }

    /** The headline status for a set of counts, by URGENCY; no items at all means none. */
    public static function worst(array $counts): string
    {
        foreach (self::URGENCY as $status) {
            if (($counts[$status] ?? 0) > 0) {
                return $status;
            }
        }

        return self::NONE;
    }

    private static function date(mixed $value): ?CarbonImmutable
    {
        if ($value === null || $value === '') {
            return null;
        }
        if ($value instanceof CarbonInterface) {
            return CarbonImmutable::parse($value->toDateString());
        }

        return CarbonImmutable::parse(substr((string) $value, 0, 10));
    }
}
