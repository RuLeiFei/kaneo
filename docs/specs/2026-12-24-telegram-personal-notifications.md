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
   запросы к Telegram Bot API идут через лёгкий reverse-proxy на зарубежном сервере.
   Входящий webhook от Telegram не используется — только long polling через прокси.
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
- Отдельный постоянно работающий relay-сервис: на зарубежном сервере только
  stateless reverse-proxy к `api.telegram.org`.

## Транспорт: зарубежный прокси + long polling

### Зарубежный прокси

На зарубежном сервере поднимается минимальный HTTPS reverse-proxy без логики
Telegram-бота:

```nginx
server {
    listen 443 ssl;
    server_name tg-proxy.example.com;

    # Доступ только с IP российского сервера Kaneo
    allow <KANEO_SERVER_IP>;
    deny all;

    location /bot {
        proxy_pass https://api.telegram.org;
        proxy_set_header Host api.telegram.org;
        proxy_ssl_server_name on;
        proxy_read_timeout 60s;
    }
}
```

- Прокси принимает пути вида `/bot<TOKEN>/<method>` и передаёт их в
  `https://api.telegram.org/bot<TOKEN>/<method>`.
- Токен бота проходит через прокси, поэтому доступ к прокси ограничивается IP
  сервера Kaneo (файрвол + `allow/deny`), используется только HTTPS.
- Никаких входящих запросов от Telegram на российский сервер нет.

### Long polling

- API Kaneo после запуска (и при изменении настроек бота) запускает фоновый
  polling-цикл `getUpdates` через прокси:
  - `GET <TELEGRAM_API_BASE_URL>/bot<TOKEN>/getUpdates?timeout=30&offset=<next>&allowed_updates=["message"]`
  - таймаут HTTP-запроса должен быть больше 30 секунд (например, 40–45 с).
- В БД хранится `update_id` offset (таблица `telegram_bot_state`), чтобы не
  терять и не дублировать команды после перезапуска.
- В одном инстансе polling-цикл должен работать в одном экземпляре: используется
  существующий механизм лидера планировщика или Postgres advisory lock.
- При ошибках сети/прокси — backoff и лог; цикл не должен ронять API.
- При сохранении/проверке токена владелец вызывает `getMe` и `deleteWebhook`
  через прокси (если ранее был установлен webhook), чтобы polling работал.

## Настройка бота владельцем инстанса

Раздел: **Settings → Admin → Instance settings** (доступ по праву
`instance:settings`, существующая страница настроек инстанса).

Поля:

- **Telegram-бот включён** — использовать канал на инстансе;
- **Токен бота** — secret, write-only: после сохранения возвращается только
  `telegramBotConfigured: true` и маска; изменить можно, введя новый токен;
- **Базовый URL Bot API / прокси** — опционально, по умолчанию
  `https://api.telegram.org`; для работы из России указывается
  `https://tg-proxy.example.com`;
- **Проверить подключение** — запрос `getMe` через прокси; при успехе сохраняется
  `telegramBotUsername` и показывается `@username`.

Токен хранится в БД в зашифрованном виде (как остальные секреты) и никогда не
возвращается в API/UI и не пишется в логи.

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
5. Бот (polling-цикл) проверяет код:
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
- `telegram_api_base_url text` — базовый URL Bot API/прокси (`NULL` = `https://api.telegram.org`).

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

### Новая таблица `telegram_bot_state`

- `id text primary key` (например, `"instance"`);
- `update_offset bigint`;
- `updated_at timestamp not null`.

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
  `maskedTelegramBotToken`, `telegramBotUsername`, `telegramApiBaseUrl`;
- при сохранении токена/URL проверять `getMe` через прокси, сохранять username;
  неверный токен/недоступный прокси → понятная ошибка 400 без сохранения;
- отдельный `POST` для проверки подключения (если нужно в UI до сохранения).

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

### Polling-обработчик команд

Отдельного публичного webhook endpoint нет. Команды приходят из `getUpdates`
через прокси и обрабатываются внутри API:

- обрабатываются только `message` с текстом, начинающимся с `/`; остальные update
  пропускаются (offset всё равно сдвигается);
- `/start` без аргумента — ответ с инструкцией, никаких изменений в БД;
- `/start <код>` — нормализовать, найти `telegram_link_code` по `code_hash`:
  - не найден / `used_at` не null / `expires_at < now` → отказ;
  - валиден → транзакция:
    - `used_at = now`;
    - очистить старую привязку этого `chat_id` у других пользователей;
    - обновить/создать `user_notification_preference` пользователя:
      `telegram_chat_id = chat_id`, `telegram_username = username`,
      `telegram_linked_at = now`, `telegram_enabled = true`;
    - ответ об успехе;
- `/status` — найти пользователя по `telegram_chat_id`; показать имя/email или
  «не подключён»;
- `/stop` — очистить привязку, `telegram_enabled = false`;
- `/help` — справка;
- ошибки отправки сообщений логируются, цикл polling продолжается.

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
- поле «URL прокси / Bot API» (опционально, placeholder `https://api.telegram.org`);
- статус: `@username` при успешной проверке или ошибка;
- кнопка «Проверить подключение».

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
- Токен бота хранится зашифрованным, не возвращается в API/UI, не логируется.
- `/start` не раскрывает, существует ли чат/пользователь; неверный код — общий отказ.
- Rate limit: генерация кода (например, не чаще 5 раз в час на пользователя) и попытки
  `/start <код>` (например, 10 в минуту на чат) — минимум in-memory/БД.
- `telegram_chat_id` не отдавать в публичных ответах; в настройках достаточно
  `telegramConfigured`/`telegramUsername`.
- Текст уведомлений экранируется для `parse_mode: HTML`; ссылка на задачу строится
  через существующий `buildTaskUrl`/`context.taskUrl`.
- Зарубежный прокси не хранит состояние и не выполняет бизнес-логику; доступ к нему
  ограничен IP сервера Kaneo и HTTPS. Токен бота на прокси не логируется.
- При недоступности прокси/Telegram: ошибки доставки логируются, приложение Kaneo
  продолжает работать; polling восстанавливается с backoff.

## Тестирование

### API / unit

- генерация кода: хешируется, TTL, повторная генерация инвалидирует старый;
- `/start` без кода — отказ;
- `/start` с неверным/просроченным/использованным кодом — отказ;
- `/start` с валидным кодом — привязка, `used_at`, `telegram_enabled=true`;
- повторное использование кода — отказ;
- `/stop` — очистка привязки;
- admin settings: сохранение токена/прокси, маскирование, проверка `getMe`
  (мок/локальный mock Bot API), запрет для пользователя без `instance:settings`;
- `PUT /notification-preferences` с `telegramEnabled` без привязки;
- workspace rule с `telegramEnabled`;
- `deliverNotification`: отправка в Telegram при включённых настройках, отсутствие
  отправки при выключенном канале/правиле/проекте/боте;
- ошибки Telegram API не ломают остальные каналы;
- polling: `getUpdates` сдвигает offset, команды обрабатываются, повторный update не
  обрабатывается дважды.

### Ручной сценарий

1. Настроить прокси на зарубежном сервере, проверить `getMe` через него с сервера
   Kaneo.
2. Владелец инстанса сохраняет токен бота и URL прокси в админ-настройках.
3. Два пользователя: A — основной исполнитель, B — соисполнитель.
4. B генерирует код в настройках, отправляет `/start <код>` — привязан.
5. A назначает задачу на себя, добавляет B соисполнителем; меняет статус, пишет
   комментарий.
6. B получает личные сообщения в Telegram; A — по своим настройкам.
7. Проверить, что personal webhook у пользователей не задействован и остаётся свободным.
8. Проверить `/stop` и отключение в UI.

## Этапы реализации

1. Миграция БД: поля Telegram в `instance_settings`,
   `user_notification_preference`, `user_notification_workspace_rule`,
   таблицы `telegram_link_code`, `telegram_bot_state`.
2. Админ-настройки бота: API `getMe`/`deleteWebhook` через прокси, шифрование токена,
   UI-секция в Instance settings.
3. API пользовательских настроек: схемы, сервис, роуты генерации кода / теста /
   отключения, поля в ответах.
4. Polling-цикл и обработка команд `/start`, `/status`, `/stop`, `/help`.
5. Доставка Telegram в `delivery.ts`.
6. UI настроек канала Telegram и workspace rules, i18n.
7. Тесты, сборка форк-образа, пересборка ru-патча при смене хеша чанка, проверка на
   `kaneo.bb`.
