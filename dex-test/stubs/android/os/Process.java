package android.os;
public class Process {
    public static int myPid() { return 4242; }
    public static int myTid() { return (int) Thread.currentThread().getId(); }
    public static void killProcess(int pid) {}
}
