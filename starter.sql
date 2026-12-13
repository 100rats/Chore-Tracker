CREATE TABLE Roommates (
    name TEXT PRIMARY KEY COLLATE NOCASE
);

CREATE TABLE Chores (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    points INTEGER NOT NULL,
    roommate TEXT,
    done INTEGER NOT NULL DEFAULT 0
);

INSERT INTO Roommates (name) VALUES
    ('Alex'), ('Jordan'), ('Sam'), ('Taylor');

INSERT INTO Chores (name, points, roommate) VALUES
    ('Kitchen deep clean', 4, 'Alex'),
    ('Clean the bathroom', 4, 'Sam'),
    ('Grocery run', 4, 'Taylor'),
    ('Vacuum shared areas', 3, 'Jordan'),
    ('Mop the floors', 3, 'Jordan'),
    ('Take out bins', 2, 'Alex'),
    ('Wipe kitchen counters', 2, 'Sam'),
    ('Tidy the entryway', 2, 'Taylor');
