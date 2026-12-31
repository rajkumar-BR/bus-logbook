// The tables and columns of the logbook (each "tab" is one Postgres table).
// This is the single source of truth for the data layout: the database tables, the
// import template and the importer all come from it.
//
// Column types: text | number | date (YYYY-MM-DD) | datetime (YYYY-MM-DD HH:mm) | bool

export const TABS = {
  Schools: [
    ['school_id', 'text'], ['school_name', 'text'], ['short_name', 'text'],
    ['region', 'text'], ['active', 'bool'], ['created_at', 'datetime'], ['status', 'text'],
  ],
  Buses: [
    ['school_id', 'text'], ['bus_no', 'text'], ['reg_no', 'text'], ['chassis_no', 'text'], ['engine_no', 'text'], ['make_model', 'text'], ['year', 'number'],
    ['seats', 'number'], ['driver_name', 'text'], ['cleaner_name', 'text'], ['incharge_name', 'text'], ['status', 'text'],
    ['service_every_km', 'number'], ['service_every_days', 'number'], ['active', 'bool'], ['school_trips', 'bool'], ['min_mileage', 'number'],
  ],
  Routes: [
    ['school_id', 'text'], ['route_id', 'text'], ['route_name', 'text'], ['notes', 'text'],
    ['expected_start', 'text'], ['expected_end', 'text'], ['expected_evening_start', 'text'], ['expected_evening_end', 'text'],
    ['planned_km', 'number'], ['planned_evening_km', 'number'], ['start_stop', 'text'], ['end_stop', 'text'],
  ],
  'Route assignments': [
    ['school_id', 'text'], ['bus_no', 'text'], ['route_id', 'text'], ['from_date', 'date'], ['to_date', 'date'],
  ],
  'Daily reports': [
    ['school_id', 'text'], ['report_id', 'text'], ['report_date', 'date'], ['bus_no', 'text'], ['driver_name', 'text'],
    ['income_collected', 'number'], ['expenses', 'number'], ['notes', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  Trips: [
    ['school_id', 'text'], ['trip_id', 'text'], ['report_id', 'text'], ['trip_date', 'date'], ['bus_no', 'text'], ['trip_number', 'number'],
    ['origin', 'text'], ['destination', 'text'], ['scheduled_start', 'text'], ['actual_start', 'text'], ['scheduled_end', 'text'], ['actual_end', 'text'],
    ['planned_km', 'number'], ['start_odometer_km', 'number'], ['end_odometer_km', 'number'],
    ['actual_km', 'number'], ['extra_km', 'number'], ['late_by_minutes', 'number'], ['on_time', 'bool'],
    ['photo_link', 'text'], ['notes', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'], ['session', 'text'],
  ],
  Entries: [
    ['school_id', 'text'], ['entry_id', 'text'], ['bus_no', 'text'], ['kind', 'text'],
    ['date_in', 'date'], ['date_out', 'date'], ['days_off_road', 'number'],
    ['odometer_km', 'number'], ['system', 'text'],
    ['problem_reported', 'text'], ['root_cause', 'text'],
    ['workshop', 'text'], ['bill_no', 'text'],
    ['labour_cost', 'number'], ['total_cost', 'number'],
    ['bill_link', 'text'], ['photo_links', 'text'], ['route_at_time', 'text'],
    ['is_repeat', 'bool'], ['filled_by_ai', 'bool'],
    ['record_status', 'text'], ['replaces_entry_id', 'text'],
    ['entered_by', 'text'], ['entered_at', 'datetime'],
    ['voided_reason', 'text'], ['voided_by', 'text'], ['voided_at', 'datetime'],
  ],
  'Parts changed': [
    ['school_id', 'text'], ['entry_id', 'text'], ['bus_no', 'text'], ['system', 'text'], ['part_name', 'text'],
    ['position', 'text'], ['removed_part_no', 'text'], ['fitted_part_no', 'text'],
    ['part_cost', 'number'], ['warranty_until', 'date'], ['record_status', 'text'],
  ],
  Tyres: [
    ['school_id', 'text'], ['tyre_no', 'text'], ['make', 'text'], ['condition', 'text'],
    ['km_before', 'number'], ['status', 'text'], ['notes', 'text'],
    ['cost', 'number'], ['bought_on', 'date'], ['cost_bus', 'text'], ['bill_no', 'text'],
  ],
  'Tyre fitments': [
    ['school_id', 'text'], ['fitment_id', 'text'], ['tyre_no', 'text'], ['bus_no', 'text'], ['position', 'text'],
    ['fitted_date', 'date'], ['fitted_km', 'number'], ['removed_date', 'date'], ['removed_km', 'number'], ['removed_to', 'text'],
  ],
  'Tyre retreads': [
    ['school_id', 'text'], ['retread_id', 'text'], ['tyre_no', 'text'], ['returned_date', 'date'], ['company', 'text'],
    ['cost', 'number'], ['bus_no', 'text'], ['notes', 'text'], ['bill_link', 'text'],
  ],
  'Bill lines': [
    ['school_id', 'text'], ['entry_id', 'text'], ['line_no', 'number'], ['bus_no', 'text'], ['category', 'text'],
    ['amount', 'number'], ['description', 'text'], ['record_status', 'text'],
  ],
  'Expense items': [
    ['school_id', 'text'], ['expense_id', 'text'], ['bus_no', 'text'], ['expense_date', 'date'], ['category', 'text'],
    ['amount', 'number'], ['note', 'text'], ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
    ['fuel_id', 'text'],
  ],
  // Expense names a bus has added for itself (Add a category): kind is driver, fuel or insurance_tax and decides which tab the name appears in.
  'Expense categories': [
    ['school_id', 'text'], ['category_id', 'text'], ['bus_no', 'text'], ['name', 'text'], ['kind', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  // Who rides which bus. bus_no is blank until the office assigns the student; stop is one of that bus's timetable stops.
  Students: [
    ['school_id', 'text'], ['student_id', 'text'], ['name', 'text'], ['admission_no', 'text'], ['class_sec', 'text'],
    ['village', 'text'], ['bus_no', 'text'], ['stop', 'text'],
    ['left_date', 'date'], ['left_year', 'text'], ['left_reason', 'text'], // a student who left (loaded from the left-students file): kept as a removed record, with when and why
    ['evening_bus_no', 'text'], ['evening_stop', 'text'], // the late evening trip (classes chosen in Settings): blank = the same bus and stop as the morning
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  // A student who rides another bus for some days (the parents told the office). to_date blank = still open. fee_noted_*: the office has seen the extra-fee reminder.
  'Bus changes': [
    ['school_id', 'text'], ['change_id', 'text'], ['student_id', 'text'], ['to_bus_no', 'text'], ['to_stop', 'text'],
    ['from_date', 'date'], ['to_date', 'date'], ['reason', 'text'], ['informed_by', 'text'], ['fee_noted_at', 'datetime'], ['fee_noted_by', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  // A permanent move of a student to another bus, stop and village (the student's usual bus changes from move_date; the old place is kept, so the history can be read back).
  // fee_term: the term the move was made in; term_fee_amount: what management decided for that term (blank = the old village's fee). The terms after it use the new village.
  'Bus moves': [
    ['school_id', 'text'], ['move_id', 'text'], ['student_id', 'text'], ['move_date', 'date'],
    ['from_bus_no', 'text'], ['from_stop', 'text'], ['from_village', 'text'], ['to_bus_no', 'text'], ['to_stop', 'text'], ['to_village', 'text'],
    ['fee_term', 'number'], ['term_fee_amount', 'number'], ['reason', 'text'], ['informed_by', 'text'], ['applied_on', 'date'], // applied_on blank: a move for a later day, not applied yet
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  'Fuel records': [
    ['school_id', 'text'], ['fuel_id', 'text'], ['bus_no', 'text'], ['record_type', 'text'], ['full_tank', 'bool'], ['fuel_date', 'date'],
    ['litres', 'number'], ['odometer_km', 'number'], ['fuel_type', 'text'], ['bill_no', 'text'], ['price_per_litre', 'number'], ['amount', 'number'], ['station', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  'Fee collections': [
    ['school_id', 'text'], ['fee_id', 'text'], ['bus_no', 'text'], ['collected_date', 'date'], ['term', 'text'], ['amount', 'number'], ['note', 'text'], ['receipt_no', 'text'], ['admission_no', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  // What each student has paid, term by term (the student-wise side of the fee money; the income figures come from Fee collections and the daily reports).
  // kind: Bus fee (Term 1/2/3), Special bus fee (classes X and XII) or Extra bus fee. Only the first two settle a term.
  'Student fees': [
    ['school_id', 'text'], ['payment_id', 'text'], ['admission_no', 'text'], ['term', 'text'], ['kind', 'text'], ['amount', 'number'], ['paid_date', 'date'],
    ['receipt_no', 'text'], ['fee_id', 'text'], ['source', 'text'], ['academic_year', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  // The number of students in each class of each village, saved for an academic year (the Admission report compares years).
  'Student strength': [
    ['school_id', 'text'], ['academic_year', 'text'], ['village', 'text'], ['village_key', 'text'], ['class', 'text'], ['students', 'number'],
    ['record_status', 'text'], ['saved_by', 'text'], ['saved_at', 'datetime'],
  ],
  // The list of students of an academic year (who was in which class and village), kept so the Movement report can say who joined, left or continued.
  'Student roll': [
    ['school_id', 'text'], ['academic_year', 'text'], ['admission_no', 'text'], ['name', 'text'], ['class_sec', 'text'], ['class', 'text'], ['village', 'text'], ['village_key', 'text'], ['bus_no', 'text'],
    ['record_status', 'text'], ['saved_by', 'text'], ['saved_at', 'datetime'],
  ],
  // The bus fee of a village for each term of an academic year (academic_year blank = 2026-27, the year the fees were first entered) (term1_fee, term2_fee, term3_fee; term_fee is the older single fee, kept equal to term 1): for every class, special_fee (blank = none) for classes X and XII. Students are linked to it by their village.
  'Village fees': [
    ['school_id', 'text'], ['village_key', 'text'], ['village', 'text'], ['term_fee', 'number'], ['special_fee', 'number'], ['term1_fee', 'number'], ['term2_fee', 'number'], ['term3_fee', 'number'], ['special1_fee', 'number'], ['special2_fee', 'number'], ['special3_fee', 'number'], ['academic_year', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  // Drivers and cleaners: who they are, which bus they are on (regular, or a substitute for some days) and their attendance. user_id = their login in the driver app.
  Staff: [
    ['school_id', 'text'], ['staff_id', 'text'], ['name', 'text'], ['role', 'text'], ['phone', 'text'], ['licence_no', 'text'], ['licence_valid_until', 'date'],
    ['salary', 'number'], ['beta', 'number'], ['joined_date', 'date'], ['left_date', 'date'], ['user_id', 'text'], ['notes', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  'Staff allocations': [
    ['school_id', 'text'], ['allocation_id', 'text'], ['staff_id', 'text'], ['bus_no', 'text'], ['from_date', 'date'], ['to_date', 'date'], ['kind', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  // What a driver or cleaner was paid for a week (the beta of the weeks already paid); not an expense by itself.
  // The monthly salary of each driver and cleaner (loaded from the salary file); the bus's month is also booked as an expense (Driver / Cleaner weekly salary).
  'Staff salary': [
    ['school_id', 'text'], ['salary_id', 'text'], ['staff_id', 'text'], ['month', 'text'], ['amount', 'number'], ['bus_no', 'text'], ['source', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  'Staff payments': [
    ['school_id', 'text'], ['payment_id', 'text'], ['staff_id', 'text'], ['kind', 'text'], ['week_start', 'date'], ['week_end', 'date'], ['amount', 'number'], ['source', 'text'],
    ['paid_date', 'date'], ['expense_id', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  // Filters a user saved on a report (Students reports), by name; filters is a JSON list.
  'Saved filters': [
    ['school_id', 'text'], ['filter_id', 'text'], ['report', 'text'], ['name', 'text'], ['filters', 'text'], ['owner', 'text'],
    ['record_status', 'text'], ['created_at', 'datetime'],
  ],
  // Extra pay for a person for a week (for example work on a holiday): the amount and a comment. One line for each person and week.
  'Staff extra pay': [
    ['school_id', 'text'], ['staff_id', 'text'], ['week_start', 'date'], ['amount', 'number'], ['comment', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  'Staff attendance': [
    ['school_id', 'text'], ['staff_id', 'text'], ['att_date', 'date'], ['status', 'text'], ['source', 'text'], ['bus_no', 'text'],
    ['record_status', 'text'], ['marked_by', 'text'], ['marked_at', 'datetime'],
  ],
  Outpasses: [
    ['school_id', 'text'], ['outpass_id', 'text'], ['pass_no', 'text'], ['out_date', 'date'], ['out_time', 'text'], ['bus_no', 'text'], ['other_vehicle', 'text'],
    ['return_date', 'date'], ['return_time', 'text'], ['reason', 'text'], ['status', 'text'], ['returned_at', 'text'],
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  'Diesel prices': [
    ['school_id', 'text'], ['effective_from', 'date'], ['price_per_litre', 'number'], ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  'Trip settings': [
    ['school_id', 'text'], ['route_id', 'text'], ['effective_from', 'date'], ['start_stop', 'text'], ['end_stop', 'text'],
    ['expected_start', 'text'], ['expected_end', 'text'], ['expected_evening_start', 'text'], ['expected_evening_end', 'text'],
    ['planned_km', 'number'], ['planned_evening_km', 'number'], ['changed_by', 'text'], ['changed_at', 'datetime'], ['day_type', 'text'],
  ],
  'Bus documents': [
    ['school_id', 'text'], ['bus_no', 'text'], ['doc_type', 'text'], ['doc_number', 'text'],
    ['valid_until', 'date'], ['file_link', 'text'], ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  'Bus stops': [
    ['school_id', 'text'], ['stop_id', 'text'], ['bus_no', 'text'], ['trip_number', 'number'], ['stop_order', 'number'], ['stop', 'text'],
    ['pickup_time', 'text'], ['drop_time', 'text'], ['students', 'number'], ['record_status', 'text'],
    ['entered_by', 'text'], ['entered_at', 'datetime'], ['village', 'text'],
    ['latitude', 'number'], ['longitude', 'number'], ['radius_m', 'number'], // where the stop is: the phone app recognises arriving and leaving by it
  ],
  'Bus trips': [
    ['school_id', 'text'], ['bus_no', 'text'], ['trip_number', 'number'], ['morning_km', 'number'], ['evening_km', 'number'],
    ['trip_kind', 'text'], ['late_time', 'text'], // trip_kind 'Late evening': an extra evening-only trip for some classes; late_time is when it leaves school (07:30 style)
    ['record_status', 'text'], ['entered_by', 'text'], ['entered_at', 'datetime'],
  ],
  Workshops: [
    ['school_id', 'text'], ['workshop_name', 'text'], ['phone', 'text'], ['address', 'text'],
  ],
  Lists: [
    ['school_id', 'text'], ['systems', 'text'], ['entry_kinds', 'text'], ['bus_statuses', 'text'], ['doc_types', 'text'],
  ],
  Settings: [
    ['school_id', 'text'], ['key', 'text'], ['value', 'text'],
  ],
  'Change log': [
    ['school_id', 'text'], ['timestamp', 'datetime'], ['user', 'text'], ['action', 'text'], ['tab', 'text'],
    ['record_id', 'text'], ['field', 'text'], ['old_value', 'text'], ['new_value', 'text'],
  ],
  'AI summaries': [
    ['school_id', 'text'], ['bus_no', 'text'], ['generated_at', 'datetime'], ['summary', 'text'], ['based_on_last_entry_id', 'text'],
  ],
};

export const KINDS = {
  BREAKDOWN: 'Breakdown',
  REPAIR: 'Repair',
  SERVICE: 'Scheduled service',
  INSPECTION: 'Inspection',
};

// Categories for "Add an expense" (repair categories such as Body Work or Seat are entered on a bill instead). "Daily running" is the plain per-day total (diesel, toll...) kept in the daily report.
// (Diesel is not here: fuel is entered under the bus's Fuel expense tab and is posted as a Diesel expense from there.)
export const EXPENSE_CATEGORIES = ['Driver weekly salary', 'Driver beta', 'Cleaner weekly salary', 'Cleaner beta', 'Insurance', 'F.C - expense', 'Road tax', 'Green tax', 'Permit', 'Broker expense', 'Engine oil', 'Brake oil', 'Distilled water', 'Acid', 'AdBlue'];
export const DAILY_EXPENSE = 'Daily running';
// How the fleet page splits a bus's spending: fuel, driver (the driver's and the cleaner's salary and beta), and bus = everything else.
// Oil bought for the bus is entered under the Fuel expense tab too, so it counts with fuel.
export const OIL_EXPENSE_CATEGORIES = ['Engine oil', 'Brake oil', 'Distilled water', 'Acid', 'AdBlue'];
// The expense a refuelling is posted as: diesel and petrol are one category (the record itself says which fuel it was)
// Mileage bands on the Fleet page (km per litre over the last 12 months): at or above GOOD is green, at or above AVERAGE is orange, below is red
export const MILEAGE_GOOD = 5;
export const MILEAGE_AVERAGE = 4;
export const FUEL_CATEGORY = 'Diesel / petrol';
export const FUEL_EXPENSE_CATEGORIES = [FUEL_CATEGORY, ...OIL_EXPENSE_CATEGORIES];
export const DRIVER_EXPENSE_CATEGORIES = [DAILY_EXPENSE, 'Driver weekly salary', 'Driver beta', 'Cleaner weekly salary', 'Cleaner beta'];
// Expenses that renew a bus document: paying one sets the document's new valid-until date.
export const RENEWALS = { Insurance: { doc_type: 'Insurance', required: true }, 'F.C - expense': { doc_type: 'Fitness certificate', required: true }, 'Road tax': { doc_type: 'Road tax', required: false }, Permit: { doc_type: 'Permit', required: false } };
// Costs that are not a repair on the bus: they go in "Add an expense", never on a bill.
export const BUSINESS_EXPENSES = ['Insurance', 'F.C - expense', 'Road tax', 'Green tax', 'Permit', 'Broker expense'];
// Names used before road tax and green tax were split: old records keep them, but they are no longer offered.
export const LEGACY_EXPENSES = ['Tax'];
// "Add an expense" offers two groups; a bus can add names of its own to either, or to the fuel tab (Add a category).
export const EXPENSE_GROUPS = [
  { key: 'driver', label: 'Driver expense', cats: DRIVER_EXPENSE_CATEGORIES },
  { key: 'insurance_tax', label: 'Insurance / tax', cats: BUSINESS_EXPENSES },
];
export const CATEGORY_KINDS = { driver: 'Driver expense', fuel: 'Fuel expense', insurance_tax: 'Insurance / tax' };
// What a bill line can be. Older names are merged into the new ones.
export const BILL_CATEGORIES = ['Brakes', 'Tyres & alignment', 'Electrical Charges', 'Engine & cooling', 'Suspension', 'Body Work', 'AC / fans', 'Clutch & gearbox', 'Under Chase', 'Seat', 'Other'];
export const SYSTEM_ALIASES = { 'Battery & electrical': 'Electrical Charges', 'Doors & body': 'Body Work' };

export const STATUS = {
  ON_ROUTE: 'On route',
  IN_WORKSHOP: 'In workshop',
  OUT_OF_SERVICE: 'Out of service',
};

export const DEFAULT_LISTS = {
  school_id: [],
  systems: BILL_CATEGORIES,
  entry_kinds: Object.values(KINDS),
  bus_statuses: Object.values(STATUS),
  doc_types: ['Fitness certificate', 'Insurance', 'Permit', 'Pollution (PUC)', 'Road tax'],
};

export const DEFAULT_SETTINGS = [
  ['default_service_km', '10000'],
  ['default_service_days', '90'],
  ['repeat_window_days', '180'],
  ['late_evening_classes', 'X,XII'], // classes that can have an evening bus of their own (the late evening trip)
  ['bus_change_days', '15'], // a temporary bus change this long (or longer) reminds the office to collect the extra bus fee
  ['ai_enabled', 'TRUE'],
  ['fee_terms_due', '2'], // how many bus fee terms (1 to 3) are due now: the Students report counts a student as paid when those terms are paid
  ['academic_year', ''], // like 2026-27: set when the new academic year is started (students move up a class); stops it being done twice
  ['allowed_users', ''],
  ['reminder_emails', ''],
];

// Tables for the driver's phone app. They are read and written one query at a time (storage.live), not loaded with every
// transaction, because bus positions come in every few seconds. Times here are UTC ISO strings like 2026-12-02T03:45:10Z.
// extra indexes (besides school_id) for the tables that grow every day: a page asks for one bus on one date
export const EXTRA_INDEXES = { Attendance: ['school_id', 'att_date', 'bus_no'], 'Reminders sent': ['school_id', 'bus_no'] };

export const LIVE_TABS = {
  // one trip driven by a driver: kept for good
  'Trip runs': [
    ['school_id', 'text'], ['run_id', 'text'], ['bus_no', 'text'], ['trip_number', 'number'], ['direction', 'text'], ['run_date', 'date'],
    ['started_at', 'datetime'], ['ended_at', 'datetime'], ['status', 'text'], ['driver', 'text'],
  ],
  // when the bus arrived at and left each stop of a run: kept for good
  'Stop events': [
    ['school_id', 'text'], ['event_id', 'text'], ['run_id', 'text'], ['bus_no', 'text'], ['trip_number', 'number'], ['direction', 'text'], ['run_date', 'date'],
    ['stop_id', 'text'], ['stop', 'text'], ['stop_order', 'number'], ['planned_time', 'text'],
    ['arrived_at', 'datetime'], ['left_at', 'datetime'], ['arrived_source', 'text'], ['left_source', 'text'],
    ['latitude', 'number'], ['longitude', 'number'], ['accuracy_m', 'number'], ['recorded_by', 'text'],
  ],
  // who was on the bus on a trip (morning or evening) of a day: one row per student marked present, kept for good
  Attendance: [
    ['school_id', 'text'], ['attendance_id', 'text'], ['student_id', 'text'], ['bus_no', 'text'], ['att_date', 'date'], ['session', 'text'],
    ['marked_by', 'text'], ['marked_at', 'datetime'], ['status', 'text'],
  ],
  // a school's reminder email settings (one row per school): where replies go
  'Email settings': [
    ['school_id', 'text'], ['reply_to', 'text'], ['updated_by', 'text'], ['updated_at', 'datetime'],
  ],
  // the renewal reminder emails already sent, so each one goes out once: one row per bus, document, valid-until date and stage
  'Reminders sent': [
    ['school_id', 'text'], ['bus_no', 'text'], ['doc_type', 'text'], ['valid_until', 'date'], ['stage', 'text'], ['sent_at', 'datetime'], ['sent_to', 'text'],
  ],
  // where the bus was: removed after POSITION_DAYS days
  'Bus positions': [
    ['school_id', 'text'], ['run_id', 'text'], ['bus_no', 'text'], ['recorded_at', 'datetime'],
    ['latitude', 'number'], ['longitude', 'number'], ['accuracy_m', 'number'], ['speed_kmh', 'number'],
  ],
};
export const POSITION_DAYS = 7;

const tableOf = (tab) => TABS[tab] || LIVE_TABS[tab];
export const columnsOf = (tab) => tableOf(tab).map(([name]) => name);
export const typeOf = (tab, col) => (tableOf(tab).find(([name]) => name === col) || [])[1] || 'text';
