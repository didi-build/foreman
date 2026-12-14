// A recording stand-in for the screen lock's image write (./screen-lock-images.ts), for flow
// tests: it keeps each write it is given and answers written with a new made-up commit hash,
// unless told to refuse.
import type {
  LockImageFile,
  LockImagesResult,
  ScreenLockImages,
} from "../../core/screen-lock-report.ts";

export class FakeScreenLockImages implements ScreenLockImages {
  readonly writes: {
    repo: string;
    pullRequest: number;
    files: LockImageFile[];
    message: string;
    commitSha: string | null;
  }[] = [];
  /** When set, every write answers not written with this reason. */
  refuse: string | null = null;

  write(
    repo: string,
    pullRequest: number,
    files: readonly LockImageFile[],
    message: string,
  ): Promise<LockImagesResult> {
    const commitSha =
      this.refuse === null
        ? (this.writes.length + 1).toString(16).padStart(40, "c")
        : null;
    this.writes.push({ repo, pullRequest, files: [...files], message, commitSha });
    return Promise.resolve(
      commitSha === null
        ? { written: false, reason: this.refuse ?? "" }
        : { written: true, commitSha },
    );
  }
}
