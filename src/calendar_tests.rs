use super::*;
fn days(e: &Full, from: &str, to: &str) -> Vec<String> { // даты повторов в периоде
    expand("p", e, date_of(from).unwrap(), date_of(to).unwrap()).into_iter().map(|e| e.date).collect()
}

#[test]
fn frontmatter_fields() {
    let t = "---\ndate: 2026-12-05\ntime: 10:30\n---\n\ndate: не отсюда";
    assert_eq!((field(t, "date"), field(t, "time"), field("date: 1", "date")), (Some("2026-12-05"), Some("10:30"), None));
}

#[test]
fn round_trip_keeps_foreign_fields() {
    let mut e = Full { date: "2026-12-05".into(), time: "10:00".into(), end: "11:30".into(), title: "Врач: \"ЛОР\"".into(),
        color: "#039be5".into(), repeat: "weekly".into(), ..Default::default() };
    check(&mut e).unwrap();
    let text = render(&e, "tags: [a]\ndate: старое", "описание");
    assert!(text.contains("tags: [a]\n") && !text.contains("старое"));
    let back = parse("notes/Календарь/2026-12/2026-12-05 Врач ЛОР.md", &text).unwrap();
    assert_eq!((back.title, back.end, back.color, back.text.unwrap()), (e.title.clone(), e.end.clone(), e.color.clone(), "описание".into()));
    e.end = "09:00".into();
    assert!(check(&mut e).is_err());
}

#[test]
fn series_expand() {
    let mut e = Full { date: "2026-01-31".into(), repeat: "monthly".into(), allday: true, ..Default::default() };
    assert_eq!(days(&e, "2026-01-01", "2026-05-31"), ["2026-01-31", "2026-03-31", "2026-05-31"]);
    e.repeat = "weekdays".into();
    assert_eq!(days(&e, "2026-02-01", "2026-02-03"), ["2026-02-02", "2026-02-03"]);
    e.repeat = "weekly".into(); e.interval = 2; e.until = "2026-03-01".into();
    assert_eq!(days(&e, "2026-02-01", "2026-12-31"), ["2026-02-14", "2026-02-28"]);
    e.repeat = "yearly".into(); e.date = "2024-02-29".into(); e.interval = 1; e.until.clear();
    assert_eq!(days(&e, "2025-01-01", "2028-12-31"), ["2028-02-29"]);
    e.repeat.clear(); e.end = "2024-03-02".into();
    assert_eq!(days(&e, "2024-03-01", "2024-03-05"), ["2024-02-29"]);
}
