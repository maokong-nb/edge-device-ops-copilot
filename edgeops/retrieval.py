"""Comparable BM25 rankings with and without product/version metadata."""
import math
import re
from collections import Counter
from edgeops.data import applies


def tokens(text):
    parts = re.findall(r"[a-z0-9]+|[\u3400-\u9fff]+", text.lower())
    return [token for p in parts for token in
            ([p] if p.isascii() or len(p) == 1 else [p[i:i+2] for i in range(len(p)-1)])]


class Index:
    def __init__(self, sections):
        self.docs = sections
        self.counts = {s["id"]: Counter(
            tokens(" ".join([s["title"], s["excerpt"], *s["terms"]]))) for s in sections}
        self.df = Counter(term for bag in self.counts.values() for term in bag)
        self.length = sum(sum(bag.values()) for bag in self.counts.values())/len(sections)

    def rank(self, question, asset=None):
        weights = Counter(tokens(question))
        n = len(self.docs)

        def score(doc):
            bag = self.counts[doc["id"]]
            length = sum(bag.values())
            total = 0.0
            for t, count in weights.items():
                tf = bag[t]
                if tf:
                    idf = math.log(1+(n-self.df[t]+0.5)/(self.df[t]+0.5))
                    total += count*idf*tf*2.2/(tf+1.2*(.25+.75*length/self.length))
            return total
        eligible = [s for s in self.docs if asset is None or applies(s, asset)]
        return sorted(eligible, key=lambda s: (-score(s), s["id"]))
