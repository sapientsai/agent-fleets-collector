# Golden host readings

What `hostReadingVersion: 1` means, as files. Any program that writes or reads one must agree with all of them. Every name is made up.

- `good/`: each is taken, when the clock says `1798000000000`.
- `refused/<case>/box-a.json`: each is refused, for the reason that `refused.json` gives.

A file's own rights and size are checked too, and git can't hold those. The tests in `test/host-reading.spec.ts` cover them.
