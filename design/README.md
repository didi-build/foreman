# Design

This folder is designer-only (see [Who edits what](../docs/component-gallery.md#who-edits-what)). It holds the design brief, the two options of a design item in progress, and older features' specs. The flow is in [docs/design-workflow.md](../docs/design-workflow.md).

## Layout

```
design/
  BRIEF.md                          the design brief, when the project has one
  <area>/<feature>/options/<name>/  one option of a design item in progress
    components/                     the option's new or changed components
    screens/<screen>.screen.tsx     the option's screens
  <area>/<feature>/spec.md          an older feature's spec
```

- Option folders exist only while a design item is in progress. After Didi's pick, Foreman removes the options not picked, the Designer moves the picked one into `components/` and `screens/`, and no option folder remains at the merge (ADR 0120).
- A new design item writes no spec. An older feature's `spec.md` stays as its history; git history is the record, so do not add copies.
- No ticket numbers in folder or file names.

## Older features' specs

| Area    | Feature        | Spec                                                             |
| ------- | -------------- | ---------------------------------------------------------------- |
| gallery | Example button | [gallery/example-button/spec.md](gallery/example-button/spec.md) |
