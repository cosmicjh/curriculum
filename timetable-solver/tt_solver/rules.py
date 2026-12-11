from collections import defaultdict


def coupled_section_groups(blocks):
    sections = {}
    for i, row in enumerate(blocks):
        section = (row['grade'], row['block'], row['div'])
        if section not in sections:
            sections[section] = (row['blockLen'], defaultdict(list))
        _, subjects = sections[section]
        subjects[row['subject']].append(i)

    groups = []
    for length, subjects in sections.values():
        partial = []
        for rows in subjects.values():
            hours = sum(blocks[i]['hours'] for i in rows)
            if hours < length:
                partial.append((rows, hours))
        if len(partial) >= 2 and sum(hours for _, hours in partial) == length:
            groups.append([i for rows, _ in partial for i in rows])
    return groups
