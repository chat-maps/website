// SPDX-License-Identifier: AGPL-3.0-only
//! The members (and parents) a query was handed, to look up the next of them with the one asked
//! for (#1256): SQLite asks for one id at a time, each a few reads, one after another.
use std::collections::{HashSet, VecDeque};

/// The most members kept, of all the lists: the oldest list goes first.
const MOST: usize = 500_000;
/// The most looked up together.
const AT_ONCE: usize = 2048;

/// A type and a role: a query that asks for the stops alone has no use for the ways.
pub type Sort = (u8, u64);
type Member = (i64, Sort);
/// Whose list: a relation's or a feature's type and id, and which of its lists.
type Whose = (u8, i64, bool);
/// A list, and whether where its members are was asked for (members.bin, #1316).
type List = (Whose, Vec<Member>, bool);

#[derive(Default)]
pub struct Lists {
    lists: VecDeque<List>,
    members: usize,
    /// The sorts looked up so far.
    asked: HashSet<Sort>,
    /// How many were looked up together last. 0: none yet.
    last: usize,
    /// As a part of a read began: those two; and the relations told since.
    before: (HashSet<Sort>, usize, Vec<i64>),
}
impl Lists {
    pub fn begins(&mut self) {
        *self = Lists::default();
    }
    /// A part of a read begins (Engine::tries).
    pub fn part(&mut self) {
        self.before = (self.asked.clone(), self.last, Vec::new());
    }
    /// It's to be done over: as it was when it began.
    pub fn again(&mut self) {
        let (asked, last, told) = std::mem::take(&mut self.before);
        (self.asked, self.last) = (asked, last);
        self.lists.iter_mut().filter(|l| told.contains(&l.0.1)).for_each(|l| l.2 = false);
    }
    /// A list handed to the query.
    pub fn gives(&mut self, whose: Whose, list: impl ExactSizeIterator<Item = Member>) {
        // (One of one: nothing's next. And a column may be asked for more than once.)
        if list.len() < 2 || list.len() > MOST || self.lists.iter().rev().take(4).any(|l| l.0 == whose) {
            return;
        }
        self.members += list.len();
        self.lists.push_back((whose, list.collect(), false));
        while self.members > MOST {
            self.members -= self.lists.pop_front().map_or(0, |l| l.1.len());
        }
    }
    /// The relation whose list a feature is in, and its members, if that's not been asked before.
    pub fn untold(&mut self, t: u8, id: i64) -> Option<(i64, Vec<(u8, i64)>)> {
        let l = self.lists.iter_mut().find(|l| l.1.iter().any(|m| m.0 == id && m.1.0 == t))?;
        let ((2, rel, true), false) = (l.0, l.2) else { return None };
        l.2 = true;
        self.before.2.push(rel);
        Some((rel, l.1.iter().map(|m| (m.1.0, m.0)).collect()))
    }
    /// What to look up with a feature: it, and those next in the list it's in, more each time; of
    /// the sorts looked up so far. careful: the query may end before its last row, so at most
    /// about as many again as it has asked for. Empty: it's in none.
    pub fn next(&mut self, t: u8, id: i64, careful: bool) -> Vec<(u8, i64)> {
        let Some((list, at)) = self.lists.iter().find_map(|(_, l, _)| Some((l, l.iter().position(|m| m.0 == id && m.1.0 == t)?))) else { return Vec::new() };
        self.asked.insert(list[at].1);
        let (first, more) = if careful { (2, 2) } else { (32, 4) };
        self.last = if self.last == 0 { first } else { (self.last * more).min(AT_ONCE) };
        let mut seen = HashSet::new();
        list[at..].iter().filter(|m| self.asked.contains(&m.1)).map(|m| (m.1.0, m.0)).filter(|m| seen.insert(*m)).take(self.last).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ways(n: i64) -> Vec<Member> {
        (0..n).map(|i| (i, (1, 0))).collect()
    }

    #[test]
    fn the_next_in_its_list_more_each_time() {
        let mut l = Lists::default();
        l.gives((2, 7, true), ways(1000).into_iter());
        assert_eq!(l.next(1, 5000, false), []);
        assert_eq!(l.next(0, 5, false), [], "a node of a way's number");
        assert_eq!(l.next(1, 0, false), (0..32).map(|i| (1, i)).collect::<Vec<_>>());
        assert_eq!(l.next(1, 32, false), (32..160).map(|i| (1, i)).collect::<Vec<_>>());
        assert_eq!(l.next(1, 990, false).len(), 10);
        l.begins();
        assert_eq!(l.next(1, 0, false), []);
        l.gives((2, 7, true), ways(1000).into_iter());
        assert_eq!([0, 2, 6].map(|i| l.next(1, i, true).len()), [2, 4, 8]);
    }
    #[test]
    fn a_relations_list_is_told_once() {
        let mut l = Lists::default();
        l.gives((2, 7, true), ways(3).into_iter());
        l.gives((1, 8, false), [(5, (2, 0)), (6, (2, 0))].into_iter());
        assert_eq!(l.untold(1, 9), None);
        assert_eq!(l.untold(1, 2), Some((7, vec![(1, 0), (1, 1), (1, 2)])));
        assert_eq!(l.untold(1, 1), None);
        assert_eq!(l.untold(2, 5), None, "a feature's parents");
    }
    #[test]
    fn a_part_done_over_is_as_it_was() {
        let mut l = Lists::default();
        l.gives((2, 7, true), ways(1000).into_iter());
        for again in [false, true, true] {
            if again {
                l.again();
            }
            l.part();
            assert_eq!(l.next(1, 0, false).len(), 32);
            assert_eq!(l.untold(1, 2).map(|u| u.0), Some(7));
            assert_eq!(l.untold(1, 2), None);
        }
        assert_eq!(l.next(1, 32, false).len(), 128);
    }
    #[test]
    fn only_of_the_sorts_asked_for_and_each_once() {
        let mut l = Lists::default();
        let (way, stop) = ((1, 0), (0, 9));
        l.gives((2, 7, true), [(1, way), (2, stop), (3, way), (4, stop), (2, stop), (5, stop)].into_iter());
        assert_eq!(l.next(0, 2, false), [(0, 2), (0, 4), (0, 5)]);
        assert_eq!(l.next(1, 3, false), [(1, 3), (0, 4), (0, 2), (0, 5)]);
    }
    #[test]
    fn the_oldest_lists_go_first() {
        let mut l = Lists::default();
        for r in 0..6 {
            l.gives((2, r, true), (0..100_000).map(|i: i32| (r * 100_000 + i as i64, (1, 0))));
            l.gives((2, r, true), ways(3).into_iter());
        }
        assert_eq!((l.lists.len(), l.members), (5, MOST));
        assert_eq!(l.next(1, 5, false), []);
        assert_eq!(l.next(1, 100_005, false)[1], (1, 100_006));
    }
}
