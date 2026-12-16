import { Logger } from '@nestjs/common';
import { repl } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Client } from 'discord.js';
import { AppModule } from './app.module.js';

const HISTORY_FILE = process.env.REPL_HISTORY_PATH ?? '.nestjs_repl_history';

/**
 * The REPL boots a complete application context, just like the bot. Unless
 * explicitly enabled, avoid opening a second Discord gateway session and let
 * scheduled jobs fire from this process, which would duplicate the work of the
 * running bot.
 */
function suppressDiscordLogin(): void {
  if (process.env.REPL_DISCORD_LOGIN === 'true') {
    return;
  }
  Client.prototype.login = function () {
    return Promise.resolve('');
  };
}

function stopScheduledJobs(get: (token: unknown) => unknown): void {
  if (process.env.REPL_ENABLE_CRON === 'true') {
    return;
  }
  try {
    const scheduler = get(SchedulerRegistry) as SchedulerRegistry;
    for (const [name, job] of scheduler.getCronJobs()) {
      job.stop();
      scheduler.deleteCronJob(name);
    }
  } catch (err) {
    Logger.warn(
      `Could not stop scheduled jobs in the REPL: ${(err as Error).message}`,
      'REPL',
    );
  }
}

async function bootstrap() {
  suppressDiscordLogin();
  const replServer = await repl(AppModule);
  stopScheduledJobs(replServer.context.get);
  replServer.setupHistory(HISTORY_FILE, (err) => {
    if (err) {
      Logger.warn(
        `Could not persist REPL history to ${HISTORY_FILE}: ${err.message}`,
        'REPL',
      );
    }
  });
}
await bootstrap();
