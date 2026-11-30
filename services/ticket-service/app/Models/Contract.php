<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * A service contract covering one or more machines (machines.contract_id).
 *
 * source = cms: written only by the CMS equipment sync; superadmin routes treat it as read only.
 * source = manual: created and managed by a superadmin.
 * organization_id points at a hospital in customer-service, so it has no foreign key.
 * The contract status is never stored; derive it with App\Support\ContractStatus.
 */
class Contract extends Model
{
    public const SOURCE_CMS = 'cms';
    public const SOURCE_MANUAL = 'manual';

    /** Codes with this prefix are reserved for contracts created by the CMS sync. */
    public const CMS_CODE_PREFIX = 'CMS-';

    protected $table = 'contracts';

    protected $fillable = [
        'contract_code',
        'organization_id',
        'branch_id',
        'start_date',
        'end_date',
        'source',
        'cms_active',
    ];

    protected $casts = [
        'organization_id' => 'integer',
        'start_date' => 'date:Y-m-d',
        'end_date' => 'date:Y-m-d',
        'cms_active' => 'boolean',
    ];

    public function isCms(): bool
    {
        return $this->source === self::SOURCE_CMS;
    }
}
