# Recipe Box: rules for agents

- `components/<name>/` holds a component and its CSS, `screens/<area>/<name>.screen.tsx` a screen, `design/` the options that are not picked yet.
- An option is a folder `design/<area>/<feature>/options/<name>/`, with its own `components/` and `screens/`.
- A screen file exports `screen` with an `id`, a `title`, a `component` and its sample `props`, as `screens/recipes/recipes.screen.tsx` does. An option's screen has the id `<area>/<feature>/<option>/<screen>`.
- Colours, sizes and type come from the variables in `components/tokens.css`. A new colour is a variable at the top of the option's own CSS.
- React comes with the app that renders the screens. The project has no dependencies of its own. Do not add one.
- `npm run format` tidies white space. `npm run check` reads every component and screen for the rules above, and has to pass before every push.
