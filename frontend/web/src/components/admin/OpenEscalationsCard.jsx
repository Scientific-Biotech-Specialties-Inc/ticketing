import React, { useEffect, useState } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { ArrowUpCircle } from 'lucide-react';
import { MetricCard } from '@/components/ui/metric-card';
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

  return (
    <MetricCard
      title="Open Escalations"
      value={count ?? 0}
      loading={count === null}
      subtitle={count ? 'Waiting on you' : 'Nothing waiting on you'}
      showTooltip={false}
      icon={<ArrowUpCircle className="w-5 h-5" />}
      iconBg="bg-primary/10 text-primary"
      onClick={onOpen}
    />
  );
}

function RoutedCard() {
  const navigate = useNavigate();
  return <Card onOpen={() => navigate('/admin/escalations')} />;
}

/** The branch admin's open escalations on their dashboard; opens the Escalations page. */
export default function OpenEscalationsCard() {
  return useInRouterContext() ? <RoutedCard /> : <Card />;
}
