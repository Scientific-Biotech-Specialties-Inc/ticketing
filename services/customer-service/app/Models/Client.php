<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Laravel\Passport\HasApiTokens;

class Client extends Authenticatable
{
    use HasFactory;
    use HasApiTokens;

    protected $fillable = [ 
        'client_name',
        'address',
        'contact_number',
        'email',
        'organization_id',
    ];

    protected $hidden = [
        'credential',
    ];

    protected $casts = [
        'status' => 'boolean',
        'notify_email' => 'boolean',
        'notify_in_app' => 'boolean',
    ];

    /** The hospital this login belongs to (one hospital, many logins). */
    public function organization()
    {
        return $this->belongsTo(CustomerOrganization::class, 'organization_id');
    }

    public function credential()
    {
        return $this->hasOne(ClientCredential::class, 'client_id');
    }
}
