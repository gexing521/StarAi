import unittest

from server import extract, page_url, require_public


class WebFetchTests(unittest.TestCase):
    def test_source_url_keeps_query_and_drops_fragment(self):
        self.assertEqual(str(page_url("https://example.com/a?q=b#section")), "https://example.com/a?q=b")

    def test_external_addresses_only(self):
        require_public("1.1.1.1")
        for addr in ("127.0.0.1", "10.0.0.1", "::1", "::ffff:192.168.1.1"):
            with self.subTest(addr=addr), self.assertRaises(ValueError):
                require_public(addr)

    def test_refuses_unsupported_scheme_and_nonstandard_port(self):
        for url in ("file:///document", "https://example.com:8888/"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                page_url(url)

    def test_html_extractor_returns_source_text_and_reports_truncation(self):
        html = "<title>Example</title><nav>Menu</nav><main><script>ignored</script><p>Public source</p></main>"
        self.assertEqual(extract(html.encode(), "text/html", None, 6),
                         {"title": "Example", "text": "Public", "truncated": True})

    def test_string_decoding_and_empty_page(self):
        self.assertEqual(extract("中文".encode(), "text/plain", "UTF-8", 10)["text"], "中文")
        with self.assertRaises(ValueError):
            extract(b"<body></body>", "text/html", None, 100)
