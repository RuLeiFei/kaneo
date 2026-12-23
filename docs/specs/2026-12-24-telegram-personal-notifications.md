# Персональные Telegram-уведомления в Kaneo

**Дата:** 2026-12-24  
**Статус:** зафиксировано, к реализации  
**Репозиторий:** форк `RuLeiFei/kaneo`, ветка `feat/co-assignees` (или отдельная ветка от неё)  
**База:** `5ee922e` + изменения соисполнителей

## Цель

Добавить в Kaneo нативный персональный канал уведомлений **Telegram**, чтобы каждый
пользователь мог подключить свой личный Telegram-чат и получать в него уведомления
по задачам (включая задачи, где он соисполнитель) согласно своим настройкам Kaneo.

Канал должен быть самостоятельным каналом уведомлений рядом с email / ntfy / Gotify /
personal webhook, а не использовать personal webhook пользователя.

## Зафиксированные решения

1. **Нативный канал в форке.** Никаких отдельных relay-сервисов, плагинов и
   использования personal webhook для Telegram.
2. **Один бот на инстанс Kaneo.** Токен бота задаётся в окружении API.
3. **Валидация пользователя в `/start` по одноразовому коду.**
   - Код генерируется только авторизованным пользователем Kaneo в настройках
     уведомлений.
   - `/start` без кода сразу отклоняется с инструкцией; никакого `pending`-режима.
   - `/start <код>` проверяет код немедленно.
   - Неверный/просроченный/использованный код → отказ.
   - Верный код → привязка `telegram_chat_id ↔ user_id`, код помечается использованным.
4. **Код одноразовый, с TTL 10 минут**, хранится в БД только в виде хеша.
5. **Команды бота:** `/start`, `/start <код>`, `/status`, `/stop`, `/help`.
6. **Отправка уведомлений** идёт через существующий механизм персональных уведомлений
   (`persistNotification` / `deliverNotification`), с учётом глобальных настроек
   событий и правил воркспейса.
7. **События на первом этапе** — существующие уведомления Kaneo: назначение
   (включая соисполнителей), комментарии/упоминания, смена статуса, напоминания о
   дедлайне. Новые типы событий (приоритет/заголовок/описание/срок) в эту задачу не
   входят.
8. **Соисполнители** получают Telegram-уведомления автоматически: в форке уведомления
   уже создаются персонально каждому исполнителю.
9. **Personal webhook остаётся свободным** для собственных интеграций пользователя.
10. **Веб-интерфейс настроек** — отдельная карточка Telegram в
    `Settings → Notifications → Channels` и чекбокс Telegram в правилах воркспейса.

## Вне рамок задачи

- Telegram Mini Apps / Login Widget / подписанные данные Telegram.
- Групповые чаты и топики (для этого остаётся штатная интеграция проекта).
- Тихие часы, mute, дайджесты и другие настройки на стороне бота.
- Новые типы уведомлений, которых нет в ядре Kaneo.
- Автоматическая установка webhook бота через UI (выполняется скриптом/вручную).

## UX-поток

### Подключение Telegram

1. Пользователь открывает **Settings → Notifications → Channels → Telegram**.
2. Нажимает «Получить код» / «Подключить Telegram».
3. API создаёт одноразовый код (TTL 10 минут) и возвращает:
   - код (например, `ABCD-EFGH`);
   - deep-link `https://t.me/<bot_username>?start=<code>`.
4. Пользователь открывает бота и отправляет `/start <код>` (или переходит по deep-link).
5. Бот проверяет код:
   - неверный/просроченный → «Неверный или просроченный код. Получите новый код в
     настройках Kaneo.»;
   - верный → сохраняет привязку, отвечает «Telegram подключён к аккаунту Kaneo
     <имя> (<email>)»;
   - код помечается использованным, `telegram_enabled` становится `true`.
6. В настройках Kaneo пользователь видит статус «Подключён» и может:
   - включить/выключить канал (переключатель);
   - отправить тестовое сообщение;
   - отключить Telegram.

### Отключение

- В настройках Kaneo — кнопка «Отключить» (очищает привязку и выключает канал).
- В Telegram — `/stop` (то же самое со стороны чата).

### Команды бота

| Команда | Поведение |
| --- | --- |
| `/start` | Не привязывает; отвечает инструкцией получить код в Kaneo: Settings → Notifications → Channels → Telegram |
| `/start <код>` | Проверяет код; при успехе привязывает чат к пользователю Kaneo |
| `/status` | Показывает, привязан ли чат и к какому аккаунту Kaneo (имя/email) |
| `/stop` | Отвязывает чат и выключает Telegram-канал у пользователя |
| `/help` | Краткая справка по подключению |

## Модель данных

Миграция `0083_*` (следующая после `0082_task_co_assignees`).

### `user_notification_preference`

Добавить колонки:

- `telegram_enabled boolean not null default false`;
- `telegram_chat_id text` — числовой chat id Telegram;
- `telegram_username text` — username/имя из Telegram (для отображения, необязательно);
- `telegram_linked_at timestamp`.

### `user_notification_workspace_rule`

Добавить колонку:

- `telegram_enabled boolean not null default false`.

### Новая таблица `telegram_link_code`

- `id text primary key`;
- `user_id text not null references user(id) on delete cascade`;
- `code_hash text not null` (SHA-256 от нормализованного кода);
- `expires_at timestamp not null`;
- `used_at timestamp`;
- `created_at timestamp not null default utcNow`.

Индексы: `user_id`, `code_hash` (уникальный), `expires_at`.

Правила:

- нормализация кода: верхний регистр, убрать пробелы и дефисы;
- генерация кода: 8 символов из безопасного алфавита без похожих символов
  (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`), отображение группами по 4 (`XXXX-XXXX`);
- при генерации нового кода предыдущие неиспользованные коды пользователя можно
  инвалидировать;
- при успешной привязке один Telegram-чат может быть привязан только к одному
  пользователю; если чат уже был привязан к другому пользователю и введён валидный код
  нового — старая привязка очищается.

## API

Все пользовательские роуты — под существующим `/api/notification-preferences`.

### Изменения существующих

- `GET /api/notification-preferences` — в ответ добавить:
  - `telegramEnabled: boolean`;
  - `telegramConfigured: boolean` (есть `telegram_chat_id`);
  - `telegramAvailable: boolean` (на инстансе заданы `TELEGRAM_BOT_TOKEN` и
    `TELEGRAM_BOT_USERNAME`);
  - `telegramUsername: string | null` (кто привязан, для отображения);
  - `telegramLinkedAt: string | null`.
  - В `workspaces[]` добавить `telegramEnabled: boolean`.
- `PUT /api/notification-preferences` — принимать `telegramEnabled?: boolean`
  (включать можно только при наличии привязки; если не привязан — 400/игнорировать).
- `PUT /api/notification-preferences/workspaces/{workspaceId}` — принимать
  `telegramEnabled: boolean`.
- Схемы `schema.ts`, `response.ts`, `service.ts` обновить соответственно.
- `delivery.ts` — при `telegramEnabled && telegramChatId && rule.telegramEnabled`
  отправлять сообщение в Telegram.

### Новые роуты

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| `POST` | `/api/notification-preferences/telegram/code` | пользователь | Создать одноразовый код и deep-link. Удалить старые неиспользованные коды пользователя. Ответ: `{ code, deepLink, expiresAt }`. Требует настроенный бот, иначе 503/400. |
| `POST` | `/api/notification-preferences/telegram/test` | пользователь | Отправить тестовое сообщение в привязанный чат. Если не привязан — 400. |
| `DELETE` | `/api/notification-preferences/telegram` | пользователь | Очистить `telegram_chat_id`, `telegram_username`, `telegram_linked_at`, выключить `telegram_enabled`. |

### Webhook бота (публичный, без пользовательской сессии)

`POST /api/telegram-bot/webhook`

- Проверка заголовка `X-Telegram-Bot-Api-Secret-Token` с `TELEGRAM_WEBHOOK_SECRET`;
  при несовпадении — 401.
- Обрабатывает только `message` (текстовые команды); остальные update игнорирует с 200.
- Отвечает через Telegram Bot API `sendMessage` тому же `chat_id`.
- Ошибки внутри обработки не должны ломать webhook-ответ (логировать).
- Для неизвестных команд/текста — подсказка `/help`.

Команда `/start`:

- без аргумента — ответ с инструкцией, никаких изменений в БД;
- с аргументом — нормализовать, найти `telegram_link_code` по `code_hash`:
  - не найден / `used_at` не null / `expires_at < now` → отказ;
  - валиден → транзакция:
    - `used_at = now`;
    - очистить старую привязку этого `chat_id` у других пользователей;
    - обновить/создать `user_notification_preference` пользователя:
      `telegram_chat_id = chat_id`, `telegram_username = username`, `telegram_linked_at = now`,
      `telegram_enabled = true`;
    - ответ об успехе.

`/stop`:

- найти пользователя по `telegram_chat_id = chat_id`;
- очистить привязку, выставить `telegram_enabled = false`;
- ответ «Telegram отключён».

## Отправка уведомлений

В `apps/api/src/notification-preferences/delivery.ts`:

- после проверки `rule.isActive`, `projectMode`, `canReceiveResourceNotification`
  добавить ветку:
  ```ts
  if (
    decryptedPreference.telegramEnabled &&
    decryptedPreference.telegramChatId &&
    rule.telegramEnabled
  ) {
    deliveries.push(
      sendTelegramNotification({
        chatId: decryptedPreference.telegramChatId,
        title: content.title,
        body: content.body,
        taskUrl: context.taskUrl,
      }),
    );
  }
  ```
- Отправка через Telegram Bot API `sendMessage` (`postToTelegram` или общий helper):
  - `parse_mode: "HTML"`, экранировать `<`, `>`, `&`;
  - текст: заголовок + тело + при наличии ссылки inline-кнопка «Открыть задачу»;
  - `disable_web_page_preview: true`;
  - обрезать текст до лимита Telegram (4096 символов);
  - при ошибке `sendMessage` логировать через `safeOutboundError`, не ронять доставку
    других каналов;
  - при 403/blocked пользователем логировать; привязку не удалять автоматически
    (пользователь может отключить вручную).

Событийные настройки (`taskAssignmentEnabled`, `taskCommentEnabled`,
`taskStatusChangeEnabled`, `dueDateReminderEnabled`) уже применяются при создании
уведомления в `persistNotification`; новых проверок не требуется.

## Конфигурация окружения

| Переменная | Назначение |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Токен бота от `@BotFather`; только сервер, не отдавать в UI |
| `TELEGRAM_BOT_USERNAME` | Username бота без `@` для формирования `t.me` deep-link |
| `TELEGRAM_WEBHOOK_SECRET` | Секрет для `setWebhook(secret_token=...)` и проверки заголовка webhook |
| `TELEGRAM_API_URL` (опционально) | Свой Bot API server, по умолчанию `https://api.telegram.org` |

Если `TELEGRAM_BOT_TOKEN` или `TELEGRAM_BOT_USERNAME` не заданы, канал Telegram
недоступен (`telegramAvailable=false`), UI показывает его отключённым/скрытым,
создание кода возвращает ошибку «Telegram-бот не настроен на инстансе».

Настройка webhook бота (вручную/скриптом при деплое):

```bash
curl -s "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -d "url=https://<kaneo-domain>/api/telegram-bot/webhook" \
  -d "secret_token=${TELEGRAM_WEBHOOK_SECRET}" \
  -d 'allowed_updates=["message"]'
```

## Web UI

### Settings → Notifications → Channels

Добавить канал **Telegram** (рядом с Email/ntfy/Gotify/Webhook):

- **Не подключён:**
  - описание;
  - кнопка «Получить код»;
  - после генерации: код крупным текстом, кнопка/ссылка «Открыть бота» (deep-link),
    таймер/пояснение про 10 минут;
  - после успешной привязки — обновить состояние по `telegramConfigured`.
- **Подключён:**
  - имя аккаунта Telegram / @username;
  - переключатель `telegramEnabled` (как у других каналов);
  - кнопка «Отправить тестовое сообщение»;
  - кнопка «Отключить».
- Если `telegramAvailable=false` — канал скрыт или показан с сообщением «Не настроен
  на инстансе».

### Workspace rules

В диалоге правил воркспейса (`workspace-rule-channels.tsx`, `workspace-rule-form.tsx`,
итоговые summary) добавить чекбокс **Telegram** рядом с остальными каналами; в
состояние формы и API-запрос добавить `telegramEnabled`.

### i18n

Добавить ключи для Telegram-панели, статусов, команд и ошибок в `en-US` и `ru-RU`;
остальные локали — fallback на английский (`node scripts/i18n/check.mjs --fix`).

## Безопасность и ограничения

- Код генерируется только через авторизованный API; в БД хранится только SHA-256 хеш.
- Коды одноразовые, TTL 10 минут; при создании нового кода старые неиспользованные
  инвалидируются.
- Webhook бота проверяет `X-Telegram-Bot-Api-Secret-Token`.
- Ответы `/start` не раскрывают, существует ли чат/пользователь; неверный код — общий
  отказ.
- Rate limit: генерация кода (например, не чаще 5 раз в час на пользователя) и попытки
  `/start <код>` (например, 10 в минуту на чат) — минимум in-memory/БД.
- Токен бота и webhook-секрет никогда не возвращаются в API/UI и не логируются.
- `telegram_chat_id` не отдавать в публичных ответах; в настройках достаточно
  `telegramConfigured`/`telegramUsername`.
- Текст уведомлений экранируется для `parse_mode: HTML`; ссылка на задачу строится
  через существующий `buildTaskUrl`/`context.taskUrl`.

## Тестирование

### API / unit

- генерация кода: хешируется, TTL, повторная генерация инвалидирует старый;
- `/start` без кода — отказ;
- `/start` с неверным/просроченным/использованным кодом — отказ;
- `/start` с валидным кодом — привязка, `used_at`, `telegram_enabled=true`;
- повторное использование кода — отказ;
- `/stop` — очистка привязки;
- проверка `X-Telegram-Bot-Api-Secret-Token`;
- `PUT /notification-preferences` с `telegramEnabled` без привязки;
- workspace rule с `telegramEnabled`;
- `deliverNotification`: отправка в Telegram при включённых настройках, отсутствие
  отправки при выключенном канале/правиле/проекте;
- ошибки Telegram API не ломают остальные каналы.

### Ручной сценарий

1. Настроить бота и webhook (для локального теста — туннель либо локальный mock Bot
   API / имитация update).
2. Два пользователя: A — основной исполнитель, B — соисполнитель.
3. B генерирует код в настройках, отправляет `/start <код>` — привязан.
4. A назначает задачу на себя, добавляет B соисполнителем; меняет статус, пишет
   комментарий.
5. B получает личные сообщения в Telegram; A — по своим настройкам.
6. Проверить, что personal webhook у пользователей не задействован и остаётся свободным.
7. Проверить `/stop` и отключение в UI.

## Этапы реализации

1. Миграция БД (`telegram_link_code`, поля preference/workspace rule).
2. API настроек: схемы, сервис, роуты генерации кода / теста / отключения, поля в
   ответах.
3. Публичный webhook бота + команды `/start`, `/status`, `/stop`, `/help`.
4. Доставка Telegram в `delivery.ts`.
5. UI настроек канала Telegram и workspace rules, i18n.
6. Тесты, сборка форк-образа, пересборка ru-патча при смене хеша чанка, проверка на
   `kaneo.bb`.
