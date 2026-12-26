# Локальная проба Managed Bots

Из корня проекта, без сети и токенов при установленных зависимостях

```powershell
npm test -- src/managed-bot.test.ts src/start.test.ts
pwsh -NoProfile -File .\experiments\Start-Probe.ps1 -SelfTest
```

[Команды и управление доступом](personal.md).

## Создание

До открытия ссылки убедиться через `tgcloud webhook`, что в allowed updates есть и `message`, и `managed_bot`.
Обработчик `trial/backend/handlers/managed_bot.ts` сверяет вход с `ctx.update.managed_bot` и сохраняет
первую пару числовых ID в таблице `managed_bots`. Повтор той же пары сохраняет привязку и сбрасывает выданный доступ.
Другой создатель для того же бота навсегда отмечает эту запись как спорную без смены привязки.
Telegram не даёт отдельного признака создания, смены токена или владельца в ManagedBotUpdated.
Регистрация сама по себе не доказывает текущее владение и не авторизует агента.
При выпуске сначала выборочно опубликовать схему и применить только добавление этой таблицы,
затем выборочно опубликовать обработчик. Если нужна синхронизация, использовать `tgcloud webhook sync`
без параметров сброса очереди.
Не опрашивать менеджера через getUpdates и не менять webhook вручную.

Только после проверки открыть в Telegram
`https://t.me/newbot/karman_notes_bot`.
Выбрать свободное имя и подтвердить создание. Поля ссылки редактируемы и не подтверждают личность.

## Авторизация

В тесте доверенная сторона передаёт ID из проверенной сессии и выбранный ID бота.
Повторное событие для него отменяет привязку, поскольку оно может означать смену владельца или токена.
Только после согласия менеджер вызывает getManagedBotToken с user_id бота. Агент проверяет getMe.
Тест моделирует передачу внутри процесса. Внешнего канала выдачи секрета нет.
Для реальной передачи потребуется аутентифицированный одноразовый канал с привязкой к агенту,
сроком действия и защитой от повторного получения. Токен даёт полный доступ к боту.
Не передавать его в чат, URL создания, аргументы или файлы. Доступа к заметкам эта операция не даёт.

## Отдельный обмен

Только после авторизации и отдельного разрешения на отправку. Нужен новый пустой бот без других клиентов.
Включить Bot-to-Bot Communication Mode у обеих сторон в BotFather.
Параметры setMySettings — can_manage_bots у менеджера и can_communicate_with_bots у обеих сторон.
Скрипт настроек не меняет. В обычном локальном терминале без трассировки выполнить

```powershell
pwsh -NoProfile -File .\experiments\Start-Probe.ps1
```

Ввести одобренный ID персонального бота, затем его токен в скрытом запросе. Токен менеджера не нужен.
Одна команда /start, один опрос ответа до 10 секунд, общий бюджет запросов 25 секунд, без повторов.
Ответ проверяется по ID отправителя, личному чату и кнопке. Другие обновления не выводятся.
Очередь не подтверждается, ответ останется в ней. Повторный запуск при непустой очереди остановится.

Официальные материалы Telegram

- [Managed Bots](https://core.telegram.org/bots/features#managed-bots)
- [Bot-to-Bot Communication](https://core.telegram.org/bots/features#bot-to-bot-communication)
- [ManagedBotUpdated](https://core.telegram.org/bots/api#managedbotupdated)
- [getManagedBotToken](https://core.telegram.org/bots/api#getmanagedbottoken)
- [setMySettings](https://core.telegram.org/bots/api#setmysettings)
- [getUpdates](https://core.telegram.org/bots/api#getupdates)
- [Serverless](https://core.telegram.org/bots/serverless/)
