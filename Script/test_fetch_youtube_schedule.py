import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path
from fetch_youtube_schedule import initial_data, parse_posts, run

NOW=dt.datetime(2026,12,10,12,tzinfo=dt.timezone.utc)
def page(text="WEEKLY SCHEDULE",age="1 day ago"):
    post={"postId":"testPost123","contentText":{"runs":[{"text":text}]},"publishedTimeText":{"simpleText":age},
          "backstageAttachment":{"backstageImageRenderer":{"image":{"thumbnails":[{"url":"https://yt3.ggpht.com/flyer=w1280"}]}}}}
    data={"contents":{"backstagePostRenderer":post}}
    return "<script>var ytInitialData = "+json.dumps(data)+";</script>"

class YouTubeFallbackTests(unittest.TestCase):
    def test_embedded_json(self):
        self.assertIn("contents",initial_data(page()))
    def test_post_title_and_relative_date(self):
        posts=parse_posts(page(),NOW)
        self.assertEqual(posts[0]["id"],"testPost123")
        self.assertIn("WEEKLY SCHEDULE",posts[0]["text"])
        self.assertEqual(posts[0]["published"],dt.datetime(2026,12,9,12,tzinfo=dt.timezone.utc))
    def test_no_schedule_post_is_noop(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);(root/"schedule").mkdir()
            original={"weekStart":"2026-11-30","events":[]}
            (root/"schedule.json").write_text(json.dumps(original))
            self.assertFalse(run(root,page("New reaction video"),NOW))
            self.assertEqual(json.loads((root/"schedule.json").read_text()),original)
if __name__=="__main__":unittest.main()
