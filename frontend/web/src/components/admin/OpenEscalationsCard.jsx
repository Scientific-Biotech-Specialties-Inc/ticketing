import React, { useEffect, useState } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { ArrowRight, ArrowUpCircle } from 'lucide-react';
import { PersistentBanner } from '@/components/ui/alert-banner';
import { Button } from '@/components/ui/button';
import { getAdminEscalations, ADMIN_ESCALATIONS_CHANGED } from '@/services/ticketService';

function Card({ onOpen }) {
  const [count, setCount] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      Promise.resolve(getAdminEscalations('open'))
        .then((data) => { if (!cancelled) setCount(Number(data?.open_count) || 0); })
        .catch(() => { if (!cancelled) setCount(0); });
    };
    load();
    window.addEventListener(ADMIN_ESCALATIONS_CHANGED, load);
    return () => {
      cancelled = true;
      window.removeEventListener(ADMIN_ESCALATIONS_CHANGED, load);
    };
  }, []);

  if (!count) return null;

  return (
    <PersistentBanner
      variant="warning"
      className="items-start sm:items-center print:hidden"
      icon={<ArrowUpCircle className="h-5 w-5" />}
      title={`${count} open ${count === 1 ? 'escalation' : 'escalations'} waiting on you`}
      message="Team leads escalated these tickets to the branch admin. Reassign, send back, or resolve them."
      action={
        <Button
          size="sm"
          onClick={onOpen}
          className="text-xs gap-1.5 bg-[#252578] hover:bg-[#1d1d60] text-white font-medium cursor-pointer shrink-0"
        >
          <span>View Escalations</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Button>
      }
    />
  );
}

function RoutedCard() {
  const navigate = useNavigate();
  return <Card onOpen={() => navigate('/admin/escalations')} />;
}

/** Conditional banner for the branch admin's open escalations; opens the Escalations page. */
export default function OpenEscalationsCard() {
  return useInRouterContext() ? <RoutedCard /> : <Card />;
}
