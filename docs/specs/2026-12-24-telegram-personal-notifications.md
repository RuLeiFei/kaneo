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
2. **Один бот на инстанс Kaneo.** Настройка бота (токен) задаётся владельцем инстанса
   в админ-настройках Kaneo, а не в `.env`.
3. **Работа из России через зарубежный прокси.** Сервер Kaneo остаётся в России;
   на зарубежном сервере поднимается HTTPS reverse-proxy, через который идут:
   - исходящие запросы API Kaneo к Telegram Bot API;
   - входящий webhook Telegram → API Kaneo по секретному пути
     `/telegram/webhook/<сложный-хеш>` (хеш генерируется автоматически, чтобы адрес
     webhook не был предсказуемым).
   Отдельный постоянно работающий relay-сервис с логикой бота не поднимается.
4. **Валидация пользователя в `/start` по одноразовому коду.**
   - Код генерируется только авторизованным пользователем Kaneo в настройках
     уведомлений.
   - `/start` без кода сразу отклоняется с инструкцией; никакого `pending`-режима.
   - `/start <код>` проверяет код немедленно.
   - Неверный/просроченный/использованный код → отказ.
   - Верный код → привязка `telegram_chat_id ↔ user_id`, код помечается использованным.
5. **Код одноразовый, с TTL 10 минут**, хранится в БД только в виде хеша.
6. **Команды бота:** `/start`, `/start <код>`, `/status`, `/stop`, `/help`.
7. **Отправка уведомлений** идёт через существующий механизм персональных уведомлений
   (`persistNotification` / `deliverNotification`), с учётом глобальных настроек
   событий и правил воркспейса.
8. **События на первом этапе** — существующие уведомления Kaneo: назначение
   (включая соисполнителей), комментарии/упоминания, смена статуса, напоминания о
   дедлайне. Новые типы событий (приоритет/заголовок/описание/срок) в эту задачу не
   входят.
9. **Соисполнители** получают Telegram-уведомления автоматически: в форке уведомления
   уже создаются персонально каждому исполнителю.
10. **Personal webhook остаётся свободным** для собственных интеграций пользователя.
11. **Веб-интерфейс настроек пользователя** — карточка Telegram в
    `Settings → Notifications → Channels` и чекбокс Telegram в правилах воркспейса.

## Вне рамок задачи

- Telegram Mini Apps / Login Widget / подписанные данные Telegram.
- Групповые чаты и топики (для этого остаётся штатная интеграция проекта).
- Тихие часы, mute, дайджесты и другие настройки на стороне бота.
- Новые типы уведомлений, которых нет в ядре Kaneo.
- Long polling: используем webhook бота, проксированный через зарубежный сервер.

## Транспорт: зарубежный HTTPS reverse-proxy

На зарубежном сервере поднимается nginx (или аналог) с двумя маршрутами.

### 1. Исходящие вызовы Bot API из Kaneo

```nginx
# API Kaneo ходит сюда вместо https://api.telegram.org
location /bot {
    proxy_pass https://api.telegram.org;
    proxy_set_header Host api.telegram.org;
    proxy_ssl_server_name on;
    proxy_read_timeout 60s;
}
```

- Запрос `https://tg-proxy.example.com/bot<TOKEN>/sendMessage` уходит в
  `https://api.telegram.org/bot<TOKEN>/sendMessage`.
- Доступ к `/bot` ограничивается IP российского сервера Kaneo (файрвол + `allow/deny`),
  только HTTPS. Токен на прокси не логируется.

### 2. Входящий webhook Telegram → Kaneo

Публичный путь webhook содержит случайный сложный сегмент:

```text
https://tg-proxy.example.com/telegram/webhook/<webhook_path_token>
```

`webhook_path_token` генерируется API Kaneo автоматически (32 случайных байта,
base64url/hex, не меньше 32 символов), хранится зашифрованным в `instance_settings`
и не выводится в логи/UI. При перегенерации старый путь перестаёт работать.

```nginx
# Префикс /telegram/webhook/ пересылается в API Kaneo без изменения пути
location ^~ /telegram/webhook/ {
    proxy_pass https://<kaneo-public-domain>/api/telegram-bot/webhook/;
    proxy_set_header Host <kaneo-public-domain>;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 30s;
}
```

- Telegram вызывает `https://tg-proxy.example.com/telegram/webhook/<hash>`;
- зарубежный прокси пересылает запрос в API Kaneo по HTTPS, сохраняя hash в пути;
- API Kaneo проверяет hash пути (сравнение constant-time; при несовпадении — 404)
  и заголовок `X-Telegram-Bot-Api-Secret-Token` (при несовпадении — 401);
- заголовок секрета Telegram прокси передаёт без изменений;
- на российский сервер не требуется прямой доступ со стороны Telegram.

В настройках бота владелец инстанса задаёт только базовый URL прокси
(`https://tg-proxy.example.com`). URL webhook для `setWebhook` API Kaneo собирает сам:
`<proxy-base-url>/telegram/webhook/<webhook_path_token>`.

## Настройка бота владельцем инстанса

Раздел: **Settings → Admin → Instance settings** (доступ по праву
`instance:settings`, существующая страница настроек инстанса).

Поля:

- **Telegram-бот включён** — использовать канал на инстансе;
- **Токен бота** — secret, write-only: после сохранения возвращается только
  `telegramBotConfigured: true` и маска; изменить можно, введя новый токен;
- **Базовый URL Bot API / прокси** — например `https://tg-proxy.example.com`,
  по умолчанию `https://api.telegram.org`; используется и для вызовов Bot API,
  и как база для webhook URL;
- **Проверить подключение** — запрос `getMe` через прокси; при успехе сохраняется
  `telegramBotUsername` и показывается `@username`;
- кнопка «Перегенерировать webhook URL» — создаёт новый `webhook_path_token`
  и заново вызывает `setWebhook`.

При сохранении настроек API Kaneo:

1. Проверяет токен через `getMe` (через прокси) и сохраняет username.
2. Генерирует `webhook_path_token` (если ещё не задан) и `webhook_secret`
   (если ещё не задан), сохраняет оба зашифрованными.
3. Вызывает `setWebhook` через прокси:
   - `url = <proxy-base-url>/telegram/webhook/<webhook_path_token>`;
   - `secret_token = telegramWebhookSecret`;
   - `allowed_updates = ["message"]`.
4. Если `setWebhook`/`getMe` не прошли — настройки не сохраняются (или сохраняются с
   явной ошибкой в UI; итоговое поведение — не включать канал при ошибке).

Токен, webhook-секрет и `webhook_path_token` хранятся в БД в зашифрованном виде и
никогда не возвращаются в API/UI (кроме маски/флага «настроен») и не пишутся в логи.
Полный webhook URL не показывается пользователям; для отладки админ видит только
замаскированный вид/факт настройки.

Пока бот не настроен или выключен, `telegramAvailable = false`: пользовательский
канал Telegram недоступен, генерация кода возвращает ошибку.

## UX-поток пользователя

### Подключение Telegram

1. Пользователь открывает **Settings → Notifications → Channels → Telegram**.
2. Нажимает «Получить код» / «Подключить Telegram».
3. API создаёт одноразовый код (TTL 10 минут) и возвращает:
   - код (например, `ABCD-EFGH`);
   - deep-link `https://t.me/<bot_username>?start=<code>`.
4. Пользователь открывает бота и отправляет `/start <код>` (или переходит по deep-link).
5. Webhook бота (через прокси) проверяет код:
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

### `instance_settings`

Добавить колонки:

- `telegram_bot_enabled boolean not null default false`;
- `telegram_bot_token text` — зашифрованный токен;
- `telegram_bot_username text` — username бота без `@`, заполняется через `getMe`;
- `telegram_api_base_url text` — базовый URL Bot API/прокси (`NULL` = `https://api.telegram.org`);
- `telegram_webhook_path_token text` — зашифрованный случайный сегмент пути webhook;
- `telegram_webhook_secret text` — зашифрованный секрет для `setWebhook`/проверки заголовка.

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

Правила кодов:

- нормализация кода: верхний регистр, убрать пробелы и дефисы;
- генерация кода: 8 символов из безопасного алфавита без похожих символов
  (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`), отображение группами по 4 (`XXXX-XXXX`);
- при генерации нового кода предыдущие неиспользованные коды пользователя можно
  инвалидировать;
- при успешной привязке один Telegram-чат может быть привязан только к одному
  пользователю; если чат уже был привязан к другому пользователю и введён валидный код
  нового — старая привязка очищается.

## API

### Админ-настройки бота

Расширить существующие admin settings endpoint'ы (`GET/PUT /api/admin/settings`):

- запрос: `telegramBotEnabled?: boolean`, `telegramBotToken?: string | null`,
  `telegramApiBaseUrl?: string | null`;
- ответ: `telegramBotEnabled`, `telegramBotConfigured`,
  `maskedTelegramBotToken`, `telegramBotUsername`, `telegramApiBaseUrl`,
  `telegramWebhookConfigured`, `maskedTelegramWebhookPath`;
- при сохранении токена/URL проверять `getMe` и `setWebhook` через прокси;
  `webhook_path_token` и `webhook_secret` генерируются/хранятся на сервере и не
  передаются в API;
- отдельный `POST` для проверки подключения (`getMe`) до сохранения и `POST` для
  перегенерации webhook path с повторным `setWebhook`.

### Пользовательские роуты настроек уведомлений

Все под существующим `/api/notification-preferences`.

Изменения существующих:

- `GET /api/notification-preferences` — добавить:
  - `telegramEnabled: boolean`;
  - `telegramConfigured: boolean` (есть `telegram_chat_id`);
  - `telegramAvailable: boolean` (бот включён и настроен на инстансе);
  - `telegramUsername: string | null`;
  - `telegramLinkedAt: string | null`;
  - `telegramBotUsername: string | null` (для deep-link в UI, не секрет);
  - в `workspaces[]` добавить `telegramEnabled: boolean`.
- `PUT /api/notification-preferences` — принимать `telegramEnabled?: boolean`
  (включать можно только при наличии привязки и настроенного бота).
- `PUT /api/notification-preferences/workspaces/{workspaceId}` — принимать
  `telegramEnabled: boolean`.
- Схемы `schema.ts`, `response.ts`, `service.ts` обновить.

Новые роуты:

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| `POST` | `/api/notification-preferences/telegram/code` | пользователь | Создать одноразовый код и deep-link. Удалить старые неиспользованные коды пользователя. Ответ: `{ code, deepLink, expiresAt }`. Если бот не настроен/выключен — 400/503. |
| `POST` | `/api/notification-preferences/telegram/test` | пользователь | Отправить тестовое сообщение в привязанный чат. Если не привязан — 400. |
| `DELETE` | `/api/notification-preferences/telegram` | пользователь | Очистить `telegram_chat_id`, `telegram_username`, `telegram_linked_at`, выключить `telegram_enabled`. |

### Webhook бота (публичный, без пользовательской сессии)

`POST /api/telegram-bot/webhook/:webhookToken`

- Проверка `:webhookToken` constant-time сравнением с сохранённым
  `telegram_webhook_path_token`; при несовпадении — 404 (не раскрываем существование
  маршрута).
- Проверка заголовка `X-Telegram-Bot-Api-Secret-Token` с сохранённым
  `telegram_webhook_secret`; при несовпадении — 401.
- Обрабатывает только `message` (текстовые команды); остальные update игнорирует с 200.
- Отвечает через Telegram Bot API `sendMessage` тому же `chat_id` (через прокси).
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
      `telegram_chat_id = chat_id`, `telegram_username = username`,
      `telegram_linked_at = now`, `telegram_enabled = true`;
    - ответ об успехе.

`/status`:

- найти пользователя по `telegram_chat_id`; показать имя/email или «не подключён».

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
- Отправка через Bot API `sendMessage` через настроенный `telegramApiBaseUrl`
  (`postToTelegram`-helper или общий):
  - `parse_mode: "HTML"`, экранировать `<`, `>`, `&`;
  - текст: заголовок + тело + при наличии ссылки inline-кнопка «Открыть задачу»;
  - `disable_web_page_preview: true`;
  - обрезать текст до лимита Telegram (4096 символов);
  - при ошибке `sendMessage` логировать через `safeOutboundError`, не ронять доставку
    других каналов;
  - при 403/blocked пользователем логировать; привязку не удалять автоматически
    (пользователь может отключить вручную).
- Если бот на инстансе выключен/не настроен — Telegram-ветка не выполняется.

Событийные настройки (`taskAssignmentEnabled`, `taskCommentEnabled`,
`taskStatusChangeEnabled`, `dueDateReminderEnabled`) уже применяются при создании
уведомления в `persistNotification`; новых проверок не требуется.

## Web UI

### Админ-настройки инстанса

В существующей панели `Instance settings` добавить секцию **Telegram-бот**:

- переключатель «Включён»;
- поле «Токен бота» (password, write-only, показывает `maskedTelegramBotToken` /
  «не задан»);
- поле «URL прокси / Bot API» (placeholder `https://api.telegram.org`);
- статус webhook: «настроен» + замаскированный путь; полный URL не показывается;
- статус: `@username` при успешной проверке или ошибка;
- кнопки «Проверить подключение» и «Перегенерировать webhook URL».

### Settings → Notifications → Channels

Добавить канал **Telegram** (рядом с Email/ntfy/Gotify/Webhook):

- **Не подключён:**
  - описание;
  - кнопка «Получить код»;
  - после генерации: код крупным текстом, кнопка/ссылка «Открыть бота» (deep-link),
    пояснение про 10 минут;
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
- Токен бота и webhook-секрет хранятся зашифрованными, не возвращаются в API/UI, не
  логируются.
- Webhook бота проверяет и секретный сегмент пути (`webhook_path_token`), и
  `X-Telegram-Bot-Api-Secret-Token`; неверный путь — 404, неверный заголовок — 401.
- `webhook_path_token` — не менее 32 случайных байт (base64url/hex), хранится
  зашифрованным, не логируется и не возвращается в API; при перегенерации старый путь
  сразу перестаёт приниматься.
- Секретный путь — дополнительный слой защиты; он не заменяет проверку
  `X-Telegram-Bot-Api-Secret-Token`.
- `/start` не раскрывает, существует ли чат/пользователь; неверный код — общий отказ.
- Rate limit: генерация кода (например, не чаще 5 раз в час на пользователя) и попытки
  `/start <код>` (например, 10 в минуту на чат) — минимум in-memory/БД.
- `telegram_chat_id` не отдавать в публичных ответах; в настройках достаточно
  `telegramConfigured`/`telegramUsername`.
- Текст уведомлений экранируется для `parse_mode: HTML`; ссылка на задачу строится
  через существующий `buildTaskUrl`/`context.taskUrl`.
- Зарубежный прокси не хранит состояние и не выполняет бизнес-логику; доступ к
  `/bot` ограничен IP сервера Kaneo и HTTPS; токен на прокси не логируется.
- Доступ к `/telegram/webhook/` на прокси можно ограничить только методом POST и
  пропускать без изменений заголовок секрета Telegram; API Kaneo всё равно проверяет
  и секретный сегмент пути, и секрет.

## Тестирование

### API / unit

- генерация кода: хешируется, TTL, повторная генерация инвалидирует старый;
- `/start` без кода — отказ;
- `/start` с неверным/просроченным/использованным кодом — отказ;
- `/start` с валидным кодом — привязка, `used_at`, `telegram_enabled=true`;
- повторное использование кода — отказ;
- `/stop` — очистка привязки;
- webhook: неверный `webhookToken` → 404; неверный `X-Telegram-Bot-Api-Secret-Token`
  → 401; верный путь + секрет → обработка; старый path после перегенерации → 404;
- admin settings: сохранение токена/прокси, генерация path/secret, маскирование,
  проверка `getMe` и `setWebhook` (мок/локальный mock Bot API), запрет для
  пользователя без `instance:settings`;
- `PUT /notification-preferences` с `telegramEnabled` без привязки;
- workspace rule с `telegramEnabled`;
- `deliverNotification`: отправка в Telegram при включённых настройках, отсутствие
  отправки при выключенном канале/правиле/проекте/боте;
- ошибки Telegram API не ломают остальные каналы.

### Ручной сценарий

1. Настроить прокси на зарубежном сервере (`/bot` и `/telegram/webhook/`),
   проверить `getMe` через него с сервера Kaneo.
2. Владелец инстанса сохраняет токен бота и URL прокси в админ-настройках —
   `setWebhook` проходит на сгенерированный URL с секретным путём, статус
   `@username` отображается.
3. Два пользователя: A — основной исполнитель, B — соисполнитель.
4. B генерирует код в настройках, отправляет `/start <код>` — привязан.
5. A назначает задачу на себя, добавляет B соисполнителем; меняет статус, пишет
   комментарий.
6. B получает личные сообщения в Telegram; A — по своим настройкам.
7. Проверить, что personal webhook у пользователей не задействован и остаётся свободным.
8. Проверить `/stop` и отключение в UI.

## Этапы реализации

1. Миграция БД: поля Telegram в `instance_settings`,
   `user_notification_preference`, `user_notification_workspace_rule`, таблица
   `telegram_link_code`.
2. Админ-настройки бота: API `getMe`/`setWebhook` через прокси, генерация и шифрование
   `webhook_path_token`/секрета, UI-секция в Instance settings.
3. API пользовательских настроек: схемы, сервис, роуты генерации кода / теста /
   отключения, поля в ответах.
4. Публичный webhook бота `/api/telegram-bot/webhook` и обработка команд `/start`,
   `/status`, `/stop`, `/help`.
5. Доставка Telegram в `delivery.ts`.
6. UI настроек канала Telegram и workspace rules, i18n.
7. Тесты, сборка форк-образа, пересборка ru-патча при смене хеша чанка, проверка на
   `kaneo.bb`.
