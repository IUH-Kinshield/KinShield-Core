import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { IncidentReport } from '../xray/xray.types.js';

@Injectable()
export class ReportService {
  private readonly reports: IncidentReport[] = [];

  record(input: Omit<IncidentReport, 'id' | 'createdAt'>): IncidentReport {
    const entry: IncidentReport = {
      id: `KS-${randomUUID().slice(0, 8).toUpperCase()}`,
      createdAt: new Date().toISOString(),
      ...input,
    };
    this.reports.unshift(entry);
    if (this.reports.length > 50) {
      this.reports.pop();
    }
    return entry;
  }

  list(): IncidentReport[] {
    return this.reports;
  }

  clear(): { cleared: number } {
    const count = this.reports.length;
    this.reports.length = 0;
    return { cleared: count };
  }
}
