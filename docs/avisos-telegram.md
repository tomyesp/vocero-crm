# Avisos por Telegram (018)

Cuatro avisos a un grupo: lead nuevo, atención humana, reserva tentativa (y su
modificación) y mensaje no entregado. Código: `src/server/notify/`.

1. Crear el bot con @BotFather (`/newbot`) y un grupo privado con el bot adentro.
2. Escribir `/start@usuario_del_bot` en el grupo.
3. En `/opt/vocero-crm/.env`: `TELEGRAM_BOT_TOKEN` (secreto) y `TELEGRAM_CHAT_ID`.
4. `docker compose -f docker-compose.rpm.yml up -d app`.

Sin las dos variables no se avisa nada. De 21 a 7 (`TELEGRAM_QUIET_HOURS`, hora
argentina) llegan sin sonido. Del cliente salen nombre, últimos 4 dígitos y un
extracto corto; el botón exige sesión en el CRM. Un intento de 5 s, sin cola:
un aviso puede perderse, un mensaje del cliente no.
