# NOTES-FIX-news04 (round 7, NEWS-04 block detection from the page image)

Work in progress. Pictures (left = ground truth, right = detected; colours: ad red, body blue, headline green, header orange, masthead purple, table teal):

- /dev/shm/news04-shots/page1-v0.png (first working segmenter, before tuning; GT exists for page 1 only)
- /dev/shm/news04-shots/page2-v0.png (page 2 has no ground truth; left panel is empty)

Finding: eval/ground_truth/TC-NEWS-04.json holds 100 items, all on page 1. The harness scores page 1 only (pages_of(items)).
