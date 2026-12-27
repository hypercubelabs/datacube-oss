# Documents and media (DAT-123)

Fictional note EX-D001 links to item EX-I001 and unit EX-U01. It mentions a water meter and a loan requiring approval. The PDFs, image and synthetic voice represent no real document, person or collection.

| File | Contents |
|---|---|
| historical-note-example.pdf | One A4 page with embedded text |
| historical-note-scan-example.pdf | The same page rasterized without a text layer |
| historical-note-image-example.png | Page image for OCR |
| fictional-archive-pt.wav | Synthetic Portuguese speech, mono PCM16 at 16 kHz, 12.406 seconds |

`generate-fixtures.py` reproduces the PDFs with ReportLab and Poppler. The speech synthesizer generated the WAV. The extractor receives no expected phrase. The tiny recognition model can make mistakes, so use actual results and check the original before making decisions.

## Walkthrough for an isolated installation

1. Load the foundation package using the [main walkthrough](../README.md). In Catalog, upload these four files to a Volume you can access. Preserve files from other walkthroughs.
2. On **Collection item (example)**, add Media/Attachment operational properties `document`, `scan`, `photo` and `audio`. As in the Object View walkthrough, use a published Action with the Volume file picker to fill all four properties on EX-I001. Each reference includes the Volume, path, revision and digest. Avoid external URLs and hand-written JSON.
3. Open EX-I001 in Explorer. Its **Documents and media** section should list the linked files. Choose **Extract text** for the text PDF, then **Refresh** until **Text ready** appears. Search for `medidor`. Verify **Page 1 · PDF text** and the corresponding passage.
4. Extract the scanned PDF and the image. Both should show **Recognized text**, a page number and searchable text. Check that the scanned PDF has no artificial text layer and the result contains actual OCR output.
5. For the WAV, select **Portuguese** and click **Transcribe**. Refresh until the transcript and intervals in seconds appear. Look for the passage about the meter stored in the reserve, allowing for recognition errors. Verify that intervals end within the audio duration.
6. Reload the record and select **View extracted text**. Jobs and text should persist. A missing word should return no matches. Switching objects should never reuse the previous object's text. **Extract again** explicitly starts a new job. Opening a record alone leaves extraction idle.
7. With a restricted test identity, hide a column, exclude the object through a row filter or revoke Volume read access. The API must withhold the source job, text, cursor and snippets. Test another tenant and workspace. Revoke access during processing and confirm the text stays unpublished.
8. Replace one file in the Volume. Verify that the old reference does not present extracted text as belonging to the new file. Assign the updated reference through an Action and extract again. Restoring the exact original binding may reuse an earlier result, subject to current authorization.
9. Unsupported and oversized files should fail explicitly. Reject success with truncated text. Missing runtime or image should surface a real error. An idle executor retained by a previous SQL query must not consume extraction attempts.
10. Record the installed SHA, steps, results, console and network observations and screenshots. Exclude secrets.

## Limits and validation

Initial limits are 20 unencrypted PDF pages, 4 megapixels for PNG or JPEG, 120 seconds for mono PCM16 WAV at 16 kHz, 16 MiB per file and 512 KiB of text. The sandbox has a 210-second deadline. Supported files can still fail due to timeout or quality. PDF extraction uses embedded text where available and OCR on other pages, avoiding duplicate layers. This scope excludes MP3, M4A, video, nested references inside structs or arrays and semantic search.

The local worker check passed for the text PDF, rasterized PDF and PNG. The WAV returned three segments and peaked at about 114 MiB. PostgreSQL tests use the actual authorization and Volume services with controlled engines. The separate runtime check uses the real worker. These checks left protected installations untouched.
