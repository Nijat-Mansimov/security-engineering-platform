import { describe, expect, it } from 'vitest';
import { parseDiff } from './diff';

const DIFF = `diff --git a/rules/a.yml b/rules/a.yml
index aa0c8f9..3d8502b 100644
--- a/rules/a.yml
+++ b/rules/a.yml
@@ -4,3 +4,3 @@ name: x
 author: Demo
-status: experimental
+status: stable
 category: c
diff --git a/rules/new.yml b/rules/new.yml
new file mode 100644
index 0000000..0486c28
--- /dev/null
+++ b/rules/new.yml
@@ -0,0 +1,2 @@
+schema: sep.detection/v1
+id: x
\\ No newline at end of file
diff --git a/old.md b/old.md
deleted file mode 100644
--- a/old.md
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/logo.png b/logo.png
Binary files a/logo.png and b/logo.png differ
`;

describe('parseDiff', () => {
  const files = parseDiff(DIFF);

  it('splits files and detects status', () => {
    expect(files.map((f) => [f.path, f.status])).toEqual([
      ['rules/a.yml', 'modified'],
      ['rules/new.yml', 'added'],
      ['old.md', 'deleted'],
      ['logo.png', 'modified'],
    ]);
    expect(files[3]?.binary).toBe(true);
  });

  it('numbers lines on both sides', () => {
    const lines = files[0]!.hunks[0]!.lines;
    expect(lines).toEqual([
      { kind: 'ctx', text: 'author: Demo', oldNo: 4, newNo: 4 },
      { kind: 'del', text: 'status: experimental', oldNo: 5, newNo: null },
      { kind: 'add', text: 'status: stable', oldNo: null, newNo: 5 },
      { kind: 'ctx', text: 'category: c', oldNo: 6, newNo: 6 },
    ]);
  });

  it('counts additions and deletions and keeps no-newline notes', () => {
    expect([files[0]!.additions, files[0]!.deletions]).toEqual([1, 1]);
    expect([files[1]!.additions, files[2]!.deletions]).toEqual([2, 1]);
    expect(files[1]!.hunks[0]!.lines.at(-1)).toMatchObject({ kind: 'note' });
  });

  it('handles renames', () => {
    const [f] = parseDiff(
      'diff --git a/x.yml b/y.yml\nsimilarity index 100%\nrename from x.yml\nrename to y.yml\n',
    );
    expect(f).toMatchObject({ status: 'renamed', oldPath: 'x.yml', newPath: 'y.yml', path: 'y.yml' });
  });
});
