import React, { useState, useEffect } from 'react';
import { Mail, AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { verifyEmailChange, resendEmailChangeCode, cancelEmailChange } from '@/services/authService';

/**
 * Shown while a new email address waits for the 6-digit code sent to it. The account keeps its
 * current address until the code is entered here.
 */
export default function EmailChangeVerification({ pending, onVerified, onCancelled, onPendingChange }) {
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [resendIn, setResendIn] = useState(pending.resend_in ?? 0);

  useEffect(() => {
    setResendIn(pending.resend_in ?? 0);
  }, [pending]);

  useEffect(() => {
    if (resendIn <= 0) return undefined;
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  const handleVerify = async (e) => {
    e.preventDefault();
    if (code.length !== 6 || submitting) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const res = await verifyEmailChange(code);
      onVerified(res.email, res.message);
    } catch (err) {
      setCode('');
      const remaining = err?.remaining_attempts;
      setError(
        remaining
          ? `${err.message} ${remaining} ${remaining === 1 ? 'try' : 'tries'} left.`
          : err?.message || 'Could not confirm the code. Please try again.'
      );
      // Expired, locked out or taken: there is nothing left to verify.
      if (['CODE_EXPIRED', 'TOO_MANY_ATTEMPTS', 'EMAIL_ALREADY_EXISTS'].includes(err?.error)) {
        onCancelled(err.message, true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (resending || resendIn > 0) return;
    setResending(true);
    setError('');
    setNotice('');
    try {
      const res = await resendEmailChangeCode();
      setNotice('A new code has been sent.');
      if (res.email_change) onPendingChange(res.email_change);
    } catch (err) {
      if (err?.retry_after) setResendIn(err.retry_after);
      setError(err?.message || 'Could not send a new code. Please try again.');
      if (err?.error === 'CODE_EXPIRED') onCancelled(err.message, true);
    } finally {
      setResending(false);
    }
  };

  const handleCancel = async () => {
    try {
      await cancelEmailChange();
    } catch {
      // The pending change expires on its own; hiding the panel is still correct.
    }
    onCancelled('Email change cancelled. Your email address was not changed.', false);
  };

  return (
    <div className="mb-6 p-4 bg-blue-50 border border-accent/20 rounded-xl text-xs text-dark-slate">
      <p className="font-bold flex items-center gap-2 text-primary">
        <Mail size={14} /> Confirm your new email address
      </p>
      <p className="mt-2 leading-relaxed text-muted-slate">
        We sent a 6-digit code to <strong className="text-dark-slate">{pending.pending_email || pending.email}</strong>.
        Enter it to finish the change. Until then, keep using your current email address to sign in.
      </p>

      <form onSubmit={handleVerify} className="mt-4 flex flex-wrap items-center gap-2">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder="6-digit code"
          aria-label="Verification code"
          disabled={submitting}
          className="h-10 w-40 rounded-xl border border-border bg-card px-3 text-sm tracking-widest text-dark-slate focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/10"
        />
        <Button type="submit" size="sm" disabled={code.length !== 6 || submitting} className="cursor-pointer">
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
              Confirming...
            </>
          ) : (
            'Confirm'
          )}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleResend}
          disabled={resending || resendIn > 0}
          className="cursor-pointer"
        >
          {resending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
              Sending...
            </>
          ) : resendIn > 0 ? (
            `Resend code (${resendIn}s)`
          ) : (
            'Resend code'
          )}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={handleCancel} className="cursor-pointer">
          Cancel change
        </Button>
      </form>

      {error && (
        <p className="mt-2 text-[11px] text-red-600 font-medium flex items-center gap-1">
          <AlertCircle size={12} /> {error}
        </p>
      )}
      {notice && !error && <p className="mt-2 text-[11px] text-emerald-700 font-medium">{notice}</p>}
    </div>
  );
}
