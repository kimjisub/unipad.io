/** Structured source locations accompany, rather than replace, diagnostic logs. */
export interface PackIssue {
  section: 'info' | 'keySound' | 'keyLed' | 'autoPlay';
  kind: 'format' | 'range' | 'missingSound' | 'missingInfo';
  file: string;
  /** Null identifies a file name or an absent value, rather than a source line. */
  line: number | null;
  content: string;
}

export class PackIssues {
  readonly messages: string[] = [];
  readonly issues: PackIssue[] = [];
  add(message: string, issue: PackIssue): void {
    this.messages.push(message);
    this.issues.push(issue);
  }
}
