// Who may do what. Every login has a role:
//   management  everything: all pages, edit and delete, the Users page
//   staff       (shown as "Admin staff") also records bus changes (a student on another bus for some days), but cannot open Settings.
//               Adds data (bills, bus days, expenses, fuel, fees, tyres, outpasses) and looks at buses and timetables.
//               No edit or delete, and no Fleet page, Reports, Charts, Change log or Users; a bus page shows no service history.
//               Admin staff may use the Import page (bus records and fuel expense), as management do.
//   driver      only the bus linked to the account: its timetable, adding fuel records and recording bus days. Nothing else.
//   security    only the Outpasses page: looks at the outpasses and adds new ones.
//   staff_in_charge  the Timetable page (only the location of a stop can be changed) and the Attendance page (marks who is present, and adds and
//                    edits students and puts them on a bus, as Admin staff do; removing a student stays with management)
// A login made before roles existed counts as management, so nobody loses access.

export const ROLES = ['management', 'staff', 'security', 'staff_in_charge', 'driver'];
export const ROLE_LABELS = { management: 'Management', staff: 'Admin staff', security: 'Security', staff_in_charge: 'Staff in charge', driver: 'Driver' };
// Staff can start using the app as soon as they register. Every other role waits for a manager to approve it.
export const needsApproval = (role) => role !== 'staff';
export const normaliseRole = (raw) => (!raw ? 'management' : ROLES.includes(raw) ? raw : 'driver'); // blank = an old login; anything unknown gets the least access
export const isManagement = (role) => normaliseRole(role) === 'management';

const BUS = '[^/]+';
const STAFF_GET = [
  /^\/api\/(lists|account|buses|trip-plans|tyres|outpasses|users|students|attendance|bus-changes)$/, // staff see the list of users, the students, their attendance and the bus changes
  new RegExp(`^/api/buses/${BUS}$`),
  new RegExp(`^/api/buses/${BUS}/(timetable|fuel|fees|gps-day)$`),
  /^\/api\/import\/(template|fees\/template|fuel\/statement-template|fuel\/km-template|students\/template|salary\/template|left\/template)$/, // the import templates
  /^\/api\/staff(\.xlsx|\/attendance|\/beta|\/beta\.xlsx|\/salary)?$/, // drivers and cleaners: the list, attendance, the weekly beta and the monthly salary
  /^\/api\/reports\/students(\.xlsx|\/detail|\/detail\.xlsx)?$/, // the By village, Fee status and Detailed student reports
  /^\/api\/students\/left$/, // the students who left
  /^\/api\/saved-filters$/, // the filters a person saved on a report
  /^\/api\/village-fees(\.xlsx|\/check(\.xlsx)?)?$/, // the bus fee of each village, and the fee each student is linked to
];
const STAFF_POST = [
  /^\/api\/(entries|check-repeat|bills\/read|reports\/daily|reports\/expense|tyres|tyres\/retread-return|tyres\/move|outpasses|buses|users|students|students\/assign|import|import\/fuel|import\/fees|import\/students|import\/salary|import\/left)$/, // staff import files, and add users (the server limits which roles) and students
  new RegExp(`^/api/buses/${BUS}/(fuel|fees|categories|late-trip)$`),
  /^\/api\/outpasses\/[^/]+\/return$/,
  /^\/api\/bus-changes(\/[^/]+\/fee-noted)?$/, // record a bus change, or mark its extra-fee reminder as seen
  /^\/api\/village-fees(\/copy)?$/, // set the bus fee of a village
  /^\/api\/saved-filters(\/remove)?$/,
  /^\/api\/staff(\/remove|\/allocations|\/allocations\/remove|\/attendance|\/attendance\/all|\/attendance\/clear|\/extra-pay|\/paid|\/paid\/all)?$/, // add or change a driver or cleaner, their buses and their attendance
];
// staff may add and change timetable stops and trip km (deleting stays with management)
// staff change a student's details and bus (assigning the students not yet on a bus); removing stays with management
const STAFF_PUT_STUDENT = /^\/api\/students\/[^/]+$/;
const STAFF_PUT_CHANGE = /^\/api\/bus-changes\/[^/]+$/; // change or extend a bus change; removing one stays with management
const STAFF_TIMETABLE = [new RegExp(`^/api/buses/${BUS}/stops$`), new RegExp(`^/api/buses/${BUS}/trips/[^/]+/km$`), /^\/api\/stops\/[^/]+$/];
// security: look at the outpasses and add one (the list of buses is for the vehicle choice on the form)
const SECURITY_GET = /^\/api\/(account|lists|outpasses)$/;
// staff in charge: the timetable of any bus, and the location of a stop
const INCHARGE_GET = [/^\/api\/(account|lists|students|attendance)$/, new RegExp(`^/api/buses/${BUS}/timetable$`)]; // the students and their attendance: they mark who is present
const ATTENDANCE = /^\/api\/attendance$/;
const INCHARGE_PUT = /^\/api\/stops\/[^/]+\/location$/;
const INCHARGE_STUDENT_POST = /^\/api\/students(\/assign)?$/; // add a student, or put a village on a bus: as Admin staff
const DRIVER_GET = [/^\/api\/(lists|account|buses|trip-plans|students)$/]; // students: the server returns only the driver's own bus
const DRIVER_BUS_GET = new RegExp(`^/api/buses/(${BUS})(/(timetable|fuel|run|gps-day))?$`);
// a driver starts a trip of their own bus and then reports to it; the server checks the trip is of their bus
const DRIVER_POST = [/^\/api\/reports\/daily$/, /^\/api\/runs\/[^/]+\/(end|events|positions)$/];
const DRIVER_BUS_POST = new RegExp(`^/api/buses/(${BUS})/(fuel|runs)$`);

const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// user: { role, bus_no }. Returns whether this login may make this call. (Choosing which rows a driver sees inside a call is done by the server.)
export function mayCall(user, method, path) {
  const role = normaliseRole(user?.role);
  if (role === 'management') return true;
  const read = method === 'GET' || method === 'HEAD';
  const api = path.startsWith('/api/');
  if (role === 'staff') {
    if (!api) return true; // the pages and bill/photo files
    if (read) return STAFF_GET.some((re) => re.test(path));
    if (method === 'POST') return STAFF_POST.some((re) => re.test(path)) || STAFF_TIMETABLE[0].test(path);
    return method === 'PUT' && (STAFF_TIMETABLE.slice(1).some((re) => re.test(path)) || STAFF_PUT_STUDENT.test(path) || STAFF_PUT_CHANGE.test(path) || ATTENDANCE.test(path));
  }
  if (role === 'security') {
    if (!api) return !path.startsWith('/files/');
    return read ? SECURITY_GET.test(path) : method === 'POST' && path === '/api/outpasses';
  }
  if (role === 'staff_in_charge') {
    if (!api) return !path.startsWith('/files/');
    if (read) return INCHARGE_GET.some((re) => re.test(path));
    if (method === 'POST') return INCHARGE_STUDENT_POST.test(path);
    return method === 'PUT' && (INCHARGE_PUT.test(path) || ATTENDANCE.test(path) || STAFF_PUT_STUDENT.test(path));
  }
  // driver
  if (!api) return !path.startsWith('/files/'); // the pages, but no bills or photos
  const own = user?.bus_no ? String(user.bus_no) : null;
  if (read) {
    if (DRIVER_GET.some((re) => re.test(path))) return true;
    const m = DRIVER_BUS_GET.exec(path);
    return Boolean(m && own && decode(m[1]) === own);
  }
  if (method !== 'POST') return false;
  if (DRIVER_POST.some((re) => re.test(path))) return true; // the body's bus is checked against the account's bus by the server
  const m = DRIVER_BUS_POST.exec(path);
  return Boolean(m && own && decode(m[1]) === own);
}

// What each role can do, for the Users page.
export const ACCESS = {
  management: {
    summary: 'Everything: all pages and buses, edit and delete, Reports, Charts, Change log, Import and the Users page.',
    pages: ['Fleet', 'Buses', 'Timetable', 'Attendance (mark present)', 'Outpasses', 'Tyres', 'Enter a bill', 'Reports', 'Charts', 'Change log', 'Import', 'Users'],
    can: 'Add, edit and delete everything, including students. Approve and manage users.',
  },
  staff: {
    summary: 'Adds data, buses and users (admin staff and drivers), looks at buses and edits timetables (add and change stops and km). Cannot delete, edit or approve users or anything else, and cannot see the Fleet page, Reports, Charts or Change log.',
    pages: ['Buses', 'Timetable', 'Attendance (mark present, bus changes)', 'Import', 'Village fees (set and check the bus fee of each village)', 'Students report (By village and Fee status, with Excel downloads)', 'Drivers and cleaners (buses, attendance, weekly beta)', 'Outpasses', 'Tyres', 'Enter a bill', 'Bus pages without the service history'],
    can: 'Edit timetables: add and change stops and trip km. Add and edit students (put each on a bus and stop) and record a bus change when a student rides another bus for some days. Add the late evening trip of a bus. Import files: bus records and the monthly fuel statements. Add: users (admin staff and drivers, a driver then waits for the approval of management), buses, bills, bus days, expenses, fuel, fees collected, tyres, outpasses (and mark them returned).',
  },
  security: {
    summary: 'Sees only the Outpasses page and adds new outpasses. Cannot mark them returned, edit or delete.',
    pages: ['Outpasses'],
    can: 'Add outpasses and print them.',
  },
  staff_in_charge: {
    summary: 'Sees the Timetable page, where only the location of a stop can be changed, and the Attendance page, where students are marked present, added and edited.',
    pages: ['Timetable (all buses, location only)', 'Attendance (all buses: mark present, add and edit students)'],
    can: 'Set the location of a stop. Mark students present on a trip. Add and edit students and put them on a bus. Cannot remove students, or add, edit or delete stops, times or km.',
  },
  driver: {
    summary: 'Sees only the bus linked to the account.',
    pages: ['Buses (own bus only)', 'Timetable (own bus only)', 'Attendance (students of the own bus, view only)'],
    can: 'Add fuel records and record bus days for the own bus.',
  },
};
