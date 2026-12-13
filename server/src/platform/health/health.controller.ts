import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Public } from '../../collaboration/access/access-policy';
import { NoRateLimit } from '../throttle/rate-limit';
import { eventLoopDelay, startEventLoopMonitor, type EventLoopDelay } from './event-loop';

@Controller('health')
@Public()
@NoRateLimit()
export class HealthController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {
    startEventLoopMonitor();
  }

  /** Liveness: never touches the database. */
  @Get()
  check(): { status: string; timestamp: string } {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }

  /**
   * Readiness: the database answers a trivial query, else 503. Also reports the
   * event-loop delay of the last minute (perf round 2, RP0.2).
   */
  @Get('ready')
  async ready(): Promise<{
    status: string;
    db: string;
    uptimeS: number;
    eventLoop: EventLoopDelay | null;
    timestamp: string;
  }> {
    try {
      await this.dataSource.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({ status: 'error', db: 'unreachable' });
    }
    return {
      status: 'ok',
      db: 'ok',
      uptimeS: Math.round(process.uptime()),
      eventLoop: eventLoopDelay(),
      timestamp: new Date().toISOString(),
    };
  }
}
