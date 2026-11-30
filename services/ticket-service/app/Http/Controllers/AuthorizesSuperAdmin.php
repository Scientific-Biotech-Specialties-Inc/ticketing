<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * 401 without a signed in user, 403 for any role other than superadmin ("Super Admin",
 * "super_admin" and "superadmin" all count). Customers carry no role, so they get 403.
 */
trait AuthorizesSuperAdmin
{
    private function denyUnlessSuperAdmin(Request $request): ?JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }

        $role = strtolower(str_replace([' ', '_', '-'], '', (string) ($user->role ?? '')));
        if ($role !== 'superadmin') {
            return response()->json(['message' => 'Access denied: Super Admin role required.'], 403);
        }

        return null;
    }
}
