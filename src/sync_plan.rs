//! Трёхсторонний план синхронизации: что отправить, получить, удалить или сохранить как конфликт.
use crate::{sync::Manifest, util::stamp};
use std::collections::BTreeSet;

#[derive(Debug, PartialEq)]
pub enum Step { Push, Pull, DeleteRemote, DeleteLocal, Conflict, Agree }

pub fn plan(local: &Manifest, remote: &Manifest, base: &Manifest) -> Vec<(String, Step)> {
    let all: BTreeSet<&String> = local.keys().chain(remote.keys()).chain(base.keys()).collect();
    all.into_iter().map(|path| {
        let (l, r, b) = (local.get(path), remote.get(path), base.get(path));
        let step = if l == r { Step::Agree }
            else if r == b { if l.is_some() { Step::Push } else { Step::DeleteRemote } }
            else if l == b { if r.is_some() { Step::Pull } else { Step::DeleteLocal } }
            // Изменено с обеих сторон: правка важнее удаления.
            else if r.is_none() { Step::Push }
            else if l.is_none() { Step::Pull }
            else { Step::Conflict };
        (path.clone(), step)
    }).collect()
}

pub fn conflict_path(path: &str) -> String {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("notes", path));
    let (stem, ext) = name.rsplit_once('.').map_or((name, String::new()), |(s, e)| (s, format!(".{e}")));
    let stem: String = stem.chars().take(60).collect();
    format!("{dir}/{stem} (конфликт {}){ext}", stamp())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::Manifest;
    use std::collections::BTreeMap;

    fn m(items: &[(&str, &str)]) -> Manifest { items.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect() }

    #[test]
    fn three_way_plan() {
        let base = m(&[("same", "1"), ("mine", "1"), ("theirs", "1"), ("both", "1"), ("gone", "1"), ("lost", "1"), ("edited", "1")]);
        let local = m(&[("same", "1"), ("mine", "2"), ("theirs", "1"), ("both", "2"), ("lost", "1"), ("new", "9")]);
        let remote = m(&[("same", "1"), ("mine", "1"), ("theirs", "3"), ("both", "3"), ("gone", "1"), ("edited", "4")]);
        let got: BTreeMap<_, _> = plan(&local, &remote, &base).into_iter().collect();
        let want = [("same", Step::Agree), ("mine", Step::Push), ("theirs", Step::Pull), ("both", Step::Conflict),
            ("gone", Step::DeleteRemote), ("lost", Step::DeleteLocal), ("edited", Step::Pull), ("new", Step::Push)];
        for (k, v) in want { assert_eq!(got[k], v, "{k}"); }
        // Без прошлого состояния ничего не удаляется.
        assert!(plan(&local, &remote, &m(&[])).iter().all(|s| !matches!(s.1, Step::DeleteLocal | Step::DeleteRemote)));
    }
}
