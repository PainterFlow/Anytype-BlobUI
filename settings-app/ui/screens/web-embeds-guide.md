Add one JSON block to the HTML your public HTTPS page returns. BlobUI reads it without running scripts. The bookmark still opens the original link.

```html
<script type="application/json" data-blobui-embed>
{
  "version": 1,
  "siteName": "Field notes",
  "title": "A winter walk",
  "description": "Photos of the valley after the first snow.",
  "author": { "name": "Ada", "avatar": "/ada.png" },
  "publishedAt": "2026-01-04",
  "attachments": [
    { "type": "image", "url": "/valley.jpg" }
  ]
}
</script>
```

Only `version`, `siteName` and `title` are required. Use plain text. For `publishedAt`, use a date as shown above or an RFC 3339 timestamp with a time zone.

Serve the page on port 443 and keep it under 768 KiB. Host the avatar and up to three images on the same origin as the page. Use PNG, JPEG or WebP images no larger than 1 MiB each. Readers choose how many attachments to show.

For a favicon beside the title, add `<link rel="icon" href="/favicon.png">` to the page. The same image limits apply. BlobUI leaves the icon out if it cannot load it.

To test, save an active Anytype API v2 key with read access to your space and enable Custom Websites. Bookmark the page and press Ctrl+R in BlobUI Settings, then Ctrl+R in Anytype. If the standard bookmark remains, check Logs for the reason.
