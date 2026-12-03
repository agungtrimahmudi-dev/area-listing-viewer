# Area Listing Viewer

A read-only Apps Script web app for browsing household records grouped by
administrative area. Pick a district, then a village, then an area unit, and the
app shows only the records that belong to that unit, with a search that stays
scoped to what is currently selected.

This is a reference implementation. Region names, codes, the spreadsheet ID and
the dataset are placeholders. No real household data is included.

## The problem

When survey records live in one flat spreadsheet, three things go wrong for the
person reading them:

- Filtering is manual. District, village and area unit are separate columns, so
  every lookup means re-filtering the sheet and remembering where you were.
- Blank rows look like data. The register contains partially filled rows, and a
  raw view treats "no household name" the same as a real record.
- Search leaks across scopes. Typing a name finds a match in a different area,
  and nothing on screen says so, so the reader assumes it belongs to the area
  they were looking at.

## What this does

Cascading filters, one source of truth.
  `LOKASI`-style district and village trees drive the selects. Choosing a village
  narrows the area list, and choosing an area loads its records.

Invalid records are dropped, not displayed.
  A row only appears if both the household sequence and the name are filled in.
  A half-entered row is a data quality problem, and showing it as a record hides
  that problem instead of surfacing it.

Search is scoped to the active selection.
  The search box queries only the currently loaded area unit, which is what makes
  the result count meaningful rather than misleading.

The app is strictly read-only.
  It reads a snapshot and never writes back, so it cannot corrupt the source sheet
  and can be handed to someone who should not have edit access.

## Design decisions

Server-side validation of the identifier.
  The area id sent from the browser is normalized and checked against the master
  list before any read. An unknown or malformed id returns a typed error rather
  than an empty table, so a broken link is diagnosable.

Status is reported as counts, not prose.
  The status strip shows master records, source rows, valid rows and ignored rows
  as numbers. That is what tells a reader whether the snapshot they are looking
  at is complete.

Caching with an explicit invalidation path.
  The metadata snapshot is cached to keep the app responsive; there is a named
  cache key and a function that clears it, rather than a cache that quietly goes
  stale.

## Layout

```
Code.gs            server: master lookup, record reads, status counts, errors
Index.html         markup and the filter/view structure
JavaScript.html    client: cascading selects, rendering, scoped search
Stylesheet.html    styling, including the mobile layout
```

Element ids are shared between `Index.html` and `JavaScript.html`; renaming one
without the other breaks the view silently, so they are kept in sync deliberately.

## Setup

1. Put the source spreadsheet id in `Code.gs`.
2. Adjust the master sheet header names to match your register.
3. Deploy as a web app. `Execute as: Me`, `Access: Anyone with the link` for
   internal use, or restricted to your domain.
4. `.clasp.json` is not committed; it names the live script project.

## Known limitations

- The snapshot is not live. Records added after the app loads appear only after a
  refresh; that is intentional for a read-only viewer but is a real limitation.
- Column matching is header-name based. A renamed column in the source sheet
  silently stops matching until the header list is updated.
- No pagination. A very large area unit renders every row at once, and the table
  becomes slow well before the data becomes unreadable.
- Category labels are stored as text, so a new category in the source appears as
  raw text rather than a mapped label.

## License

MIT, see [LICENSE](LICENSE).
