# Sourced by start.sh after migrations (ticket-service only).
# Reference data (statuses, priorities). Best effort, as before the php-fpm switch.
php artisan db:seed --class=TicketReferenceSeeder --force || true

# Queue worker for hosts without a separate worker container. Disowned so that start.sh's shutdown
# handling only tracks php-fpm and nginx.
if [ "${RUN_QUEUE_WORKER:-false}" = "true" ]; then
    (
        while true; do
            php artisan queue:work redis --sleep=3 --tries=3 --timeout=80 --max-time=3600 || true
            sleep 5
        done
    ) &
    disown
fi

# Scheduler for hosts without a separate scheduler container.
if [ "${RUN_SCHEDULER:-false}" = "true" ]; then
    (
        while true; do
            php artisan schedule:work || true
            sleep 5
        done
    ) &
    disown
fi
