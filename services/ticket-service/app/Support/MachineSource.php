<?php

namespace App\Support;

/**
 * Where a machine came from (machines.source), which decides who may change it.
 *
 *   cms     the CMS equipment sync; read only here, the next sync overwrites it
 *   crms    the CRMS push; read only here, the next push overwrites it
 *   manual  the Super Admin Customers page; the only source Super Admin may edit or delete
 *   seed    starter software added by the system; read only
 *
 * Every writer sets it explicitly. The column defaults to crms so a missed writer produces a
 * read only row, never an editable one. Only the sync takeover changes it after creation
 * (manual to cms or crms).
 */
final class MachineSource
{
    public const CMS = 'cms';
    public const CRMS = 'crms';
    public const MANUAL = 'manual';
    public const SEED = 'seed';

    public const ALL = [self::CMS, self::CRMS, self::MANUAL, self::SEED];
}
