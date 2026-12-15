# Component Gallery

This document describes the component gallery system used in this project.

## Overview

The component gallery provides a visual showcase of UI components along with their specifications. Each component has:

- A live demo
- Usage documentation
- Implementation details
- Test coverage information

## Structure

Components are organized by category:

```
components/
├── buttons/
├── forms/
├── layout/
├── navigation/
└── utilities/
```

Each component has a corresponding `.gallery.ts` file that defines its presentation in the gallery.

## Adding New Components

1. Create the component implementation in `components/`
2. Add a gallery entry file with `.gallery.ts` extension
3. Register the component in `gallery/registry.ts`
4. Write specifications in `design/<category>/<component>/spec.md`

## Gallery Entry Format

```typescript
import type { GalleryEntry } from "../types";

export const galleryEntry: GalleryEntry = {
  title: "Component Title",
  description: "Brief description of the component",
  component: MyComponent,
  examples: [
    // Example configurations
  ],
  specPath: "../design/category/component/spec.md",
};
```

## Best Practices

- Keep examples simple and focused
- Include error states where applicable
- Document accessibility considerations
- Provide clear usage guidelines
- Link to related components
