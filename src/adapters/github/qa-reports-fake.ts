// A recording stand-in for the QA App's two posts (./qa-reports.ts), for flow tests: it keeps
// each check run and comment it is given, and answers posted unless told to refuse.
import type { QaCheck, QaPostResult, QaReportPoster } from "../../core/qa-report.ts";

export class FakeQaReports implements QaReportPoster {
  readonly checks: { repo: string; check: QaCheck }[] = [];
  readonly comments: { repo: string; pullRequest: number; body: string }[] = [];
  /** When set, every post answers not posted with this reason. */
  refuse: string | null = null;

  private answer(): QaPostResult {
    return this.refuse === null
      ? { posted: true }
      : { posted: false, reason: this.refuse };
  }

  postCheck(repo: string, check: QaCheck): Promise<QaPostResult> {
    this.checks.push({ repo, check });
    return Promise.resolve(this.answer());
  }

  postComment(repo: string, pullRequest: number, body: string): Promise<QaPostResult> {
    this.comments.push({ repo, pullRequest, body });
    return Promise.resolve(this.answer());
  }
}
